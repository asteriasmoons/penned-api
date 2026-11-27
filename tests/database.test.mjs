import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {handlers} from '../dist/api/handlers.js';
import {parse,idempotent} from '../dist/api/behavior.js';
import {issueSecret} from '../dist/auth/authorization.js';

test('generated PostgreSQL DDL and Stage 5 resource handlers work in an isolated database',async t=>{
 const db=new PGlite();
 try{
  const sql=readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;');
  await db.exec(sql);
  const grants=Object.fromEntries(['documents','blocks','folders','daily_notes','tasks','templates','collections','attachments'].map(k=>[k,'read_write']));
  Object.assign(grants,{styles:'read',tags:'read',search:'read',published_documents:'read'});
  const s={keyId:'key-a',connectionId:'connection-a',spaceID:'space-a',libraryID:'library',ownerKey:'owner',permissions:grants};
  const other={...s,spaceID:'space-b'};
  await db.transaction(async tx=>{
   await tx.query('INSERT INTO libraries(id,"ownerKey","createdAt") VALUES($1,$2,now())',['library','owner']);
   await tx.query('INSERT INTO accounts(owner_key,purchase_token) VALUES($1,$2)',['owner',randomUUID()]);
   for(const space of ['space-a','space-b'])await tx.query('INSERT INTO spaces(id,"libraryID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',[space,'library',space]);
   await tx.query('INSERT INTO api_connections(id,"spaceID","ownerKey",name) VALUES($1,$2,$3,$4)',['connection-a','space-a','owner','test']);
   const {digest}=issueSecret();await tx.query('INSERT INTO api_keys(id,connection_id,name,masked_prefix,permissions,digest) VALUES($1,$2,$3,$4,$5::jsonb,$6)',['key-a','connection-a','test','pnd_test',JSON.stringify(grants),digest]);
  });
  const run=(op,p={},b={},q={},scope=s,services)=>db.transaction(tx=>{
   const d=handlers[op];return d.run({db:tx,s:scope,p,b:parse(d.schema,b),q,mutation:!op.startsWith('get_'),services});
  });
  let doc,folder,style='theme-lunarClouds',revision;
  await t.test('create and read document; cross-space read is denied',async()=>{
   doc=await run('post_v1_documents',{}, {title:'Stage 5 fixture'});
   const fetched=await run('get_v1_documents_id',{id:doc.id});
   assert.equal(fetched.title,'Stage 5 fixture');assert.equal(String(fetched.revision),'1');
   await assert.rejects(run('get_v1_documents_id',{id:doc.id},{},{},other),{code:'document_not_found'});
   const listed=await run('get_v1_documents');assert.ok(listed.some(r=>r.id===doc.id));
   const hidden=await run('get_v1_documents_id',{id:doc.id},{},{},{...s,permissions:{documents:'read'}});
   assert.equal('tipTapJSON' in hidden,false);
  });
  await t.test('atomic append works without a revision and replacement rejects stale revision',async()=>{
   const added=await run('post_v1_documents_documentId_blocks',{documentId:doc.id},{node:{type:'paragraph',content:[{type:'text',text:'Hello'}]}});
   assert.ok(added.blockID);
   revision=String(added.revision);
   await assert.rejects(run('patch_v1_documents_id',{id:doc.id},{revision:'1',title:'Stale'}),{code:'stale_revision'});
   const rows=await run('get_v1_documents_documentId_blocks',{documentId:doc.id});
   assert.ok(rows.some(r=>r.id===added.blockID));
  });
  await t.test('style discovery returns IDs and applies style with a revision',async()=>{
   const styles=await run('get_v1_styles');assert.ok(styles.some(r=>r.id===style));assert.equal(styles.some(r=>'styleJSON'in r),false);
   const applied=await run('post_v1_styles_id_apply',{id:style},{documentID:doc.id,revision});
   revision=String(applied.revision);
   const row=await run('get_v1_documents_id',{id:doc.id});assert.equal(row.appearanceJSON.themeID,'lunarClouds');
  });
  await t.test('folder deletion reparents documents rather than removing them',async()=>{
   folder=await run('post_v1_folders',{}, {title:'Parent'});
   const folderRow=await run('get_v1_folders_id',{id:folder.id});
   const moved=await run('post_v1_documents_id_move',{id:doc.id},{revision,parentID:null,folderID:folder.id});
   revision=String(moved.revision);
   await run('delete_v1_folders_id',{id:folder.id},{revision:folderRow.revision});
   const row=await run('get_v1_documents_id',{id:doc.id});
   assert.equal(row.folderID,null);revision=String(row.revision);
  });
  await t.test('trash default is recoverable; explicit permanent deletion is handed to purge coordinator',async()=>{
   const trashed=await run('delete_v1_documents_id',{id:doc.id},{revision});
   assert.equal(trashed.trashed,true);
   await assert.rejects(run('get_v1_documents_id',{id:doc.id}),{code:'document_not_found'});
   const restored=await run('post_v1_documents_id_restore',{id:doc.id},{revision:String(trashed.revision)});
   assert.equal(restored.restored,true);revision=String(restored.revision);
   let requested=false;
   const result=await run('delete_v1_documents_id',{id:doc.id},{revision,permanent:true},{},s,{purgeDocument:async(_tx,scope,id,expected)=>{requested=true;assert.equal(scope.spaceID,s.spaceID);assert.equal(id,doc.id);assert.equal(expected,revision);return {id,deleted:true};}});
   assert.equal(requested,true);assert.equal(result.deleted,true);
  });
  await t.test('idempotency uses persisted database receipts and rejects mismatched bodies',async()=>{
   let effects=0;
   const invoke=body=>db.transaction(tx=>idempotent(tx,s.keyId,'test-create','request-1',body,s.permissions,true,async()=>({id:'new-id',effects:++effects})));
   assert.deepEqual(await invoke({name:'first'}),{id:'new-id',effects:1});
   assert.deepEqual(await invoke({name:'first'}),{id:'new-id',effects:1});assert.equal(effects,1);
   await assert.rejects(invoke({name:'different'}),{code:'idempotency_key_conflict'});
  });
 }finally{await db.close();}
});

test('document writes cannot implicitly create tracked tasks without the Tasks grant',async()=>{
 const db=new PGlite();
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  await db.transaction(async tx=>{
   await tx.query('INSERT INTO libraries(id,"ownerKey","createdAt") VALUES($1,$2,now())',['l','owner']);
   await tx.query('INSERT INTO spaces(id,"libraryID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',['s','l','Space']);
  });
  const d=handlers.post_v1_documents;
  const b={title:'unauthorized',tipTapJSON:{type:'doc',content:[{type:'taskList',content:[{type:'taskItem',attrs:{id:randomUUID(),trackedTask:{id:randomUUID(),occurrenceID:randomUUID(),reminderEnabled:false,history:[]},checked:false},content:[{type:'paragraph'}]}]}]}};
  await assert.rejects(db.transaction(tx=>d.run({db:tx,s:{spaceID:'s',libraryID:'l',permissions:{documents:'write',blocks:'write'}},p:{},q:{},b:parse(d.schema,b),mutation:true})),{code:'insufficient_permission'});
  assert.equal((await db.query('SELECT count(*)::int AS count FROM documents')).rows[0].count,0);
 }finally{await db.close();}
});
