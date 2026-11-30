import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import Fastify from 'fastify';

process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/fixture';
const {validateContent}=await import('../dist/resource-content.js');
const {registerAutomation}=await import('../dist/automation-integration/integration.js');
const {accountLogin,requireAccount}=await import('../dist/account-service.js');
const {createDocument}=await import('../dist/resource-documents.js');
const {migrationTables,decodeMigrationRow,migrationManifest}=await import('../dist/migration-policy.js');
const {beginMigration,stageMigrationRows,commitMigration}=await import('../dist/migration-service.js');
const {beginSnapshot,snapshotPage,acknowledgeSnapshot,nativePull,acknowledge}=await import('../dist/sync-service.js');
const {AccessError}=await import('../dist/auth/authorization.js');
const {pool}=await import('../dist/database.js');
const root={type:'doc',content:[{type:'taskList',attrs:{id:'list',checklistAppearance:{shape:'heart',checkedColor:'#fc50b3'}},content:[{type:'taskItem',attrs:{id:'item',checked:false,checklistAppearance:{animation:'bounce',iconSize:24}},content:[{type:'paragraph',attrs:{id:'paragraph'},content:[{type:'text',text:'Preserved task'}]}]}]}]};

test('registered checklist appearance survives validation without weakening unknown-attribute rejection',()=>{
 assert.deepEqual(validateContent(root,false),root);
 const invalid=structuredClone(root);invalid.content[0].attrs.unregisteredSetting=true;
 assert.throws(()=>validateContent(invalid,false),{code:'unknown_editor_attribute'});
});

test('Create Document remains downloadable after a pending native checklist transaction commits',async()=>{
 const db=new PGlite(),app=Fastify({logger:false}),run=work=>db.transaction(work);
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  await db.exec(readFileSync(new URL('../database/automation.sql',import.meta.url),'utf8'));
  const session=await run(q=>accountLogin(q,{provider:'apple',issuer:'https://appleid.apple.com',subject:'action-sync',ownerKey:'apple:action-sync',email:null},{platform:'ios'}));
  const native=await run(q=>requireAccount(q,'Bearer '+session.accessToken));
  const spaceID=(await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[native.libraryID])).rows[0].id;
  const scope={libraryID:native.libraryID,spaceID,permissions:{documents:'read_write',blocks:'read_write',tasks:'read_write'}};
  const existing=await run(q=>createDocument(q,scope,{title:'Existing local document'}));
  const snapshot=await run(q=>beginSnapshot(q,native));
  await run(q=>snapshotPage(q,native,snapshot.snapshotID,'0',500));
  await run(q=>acknowledgeSnapshot(q,native,snapshot.snapshotID));
  const local=structuredClone(existing);local.tipTapJSON=root;
  const payload=Object.fromEntries(Object.entries(migrationTables.documents.types).map(([key,type])=>{
   const value=local[key];
   return [key,value==null?null:type==='bigint'?String(value):type==='timestamptz'?new Date(value).toISOString():value];
  }));
  const row=decodeMigrationRow(Buffer.from(JSON.stringify({resource:'documents',key:{id:existing.id},changedAt:new Date().toISOString(),deleted:false,payload,baseRevision:String(existing.revision)})));
  const manifest=migrationManifest([row],[]),batchID=randomUUID();
  await run(q=>beginMigration(q,native,batchID,manifest,'transaction'));
  await run(q=>stageMigrationRows(q,native,batchID,[row.encoded.toString('base64')],'transaction'));
  app.setErrorHandler((e,_req,reply)=>reply.code(e instanceof AccessError?e.status:500).send({error:{code:e.code??e.message}}));
  registerAutomation(app,{},run);
  const request={actionID:'documents.create',parameters:{title:'Created by action',tipTapJSON:'Created body'},idempotencyKey:'create-once',executionID:'run',shortcutID:'shortcut',stepID:'step',invocationID:'call'};
  const call=()=>app.inject({method:'POST',url:'/internal/automation/spaces/'+spaceID+'/action',headers:{authorization:'Bearer '+session.accessToken},payload:request});
  const response=await call();assert.equal(response.statusCode,200,response.body);
  const created=response.json().data;
  assert.equal(created.title,'Created by action');assert.equal(created.plainText,'Created body');
  assert.equal((await call()).json().data.id,created.id);
  const receipt=await run(q=>commitMigration(q,native,{},batchID,manifest,'transaction'));
  assert.equal(receipt.status,'applied');assert.equal(receipt.verified,true);
  assert.deepEqual((await db.query('SELECT "tipTapJSON" FROM documents WHERE id=$1',[existing.id])).rows[0].tipTapJSON,root);
  const page=await run(q=>nativePull(q,native,snapshot.cursor,500));
  const downloaded=page.transactions.flatMap(t=>t.changes).find(c=>c.resource==='documents'&&c.record_key.id===created.id);
  assert.ok(downloaded,'The created document must reach the native change feed');
  assert.equal(downloaded.deleted,false);assert.equal(downloaded.payload.title,'Created by action');
  await run(q=>acknowledge(q,native,page.nextCursor));
  assert.equal((await db.query('SELECT count(*)::int AS count FROM documents WHERE id=$1',[created.id])).rows[0].count,1);
 }finally{await app.close();await db.close();await pool.end();}
});
