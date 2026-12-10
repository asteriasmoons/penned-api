import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,cpSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import Fastify from 'fastify';
import {randomUUID} from 'node:crypto';
test('native account sessions and the selected-key playground execute against one disposable database',async t=>{
 const backend=fileURLToPath(new URL('../',import.meta.url));
 const dir=mkdtempSync(join(backend,'.stage12-docs-'));
 const db=new PGlite();let app,pool;
 try{
  cpSync(join(backend,'dist'),join(dir,'dist'),{recursive:true,filter:path=>path!==join(backend,'dist/documentation')});
  const enable=new Set(['post_v1_documents','get_v1_documents_id']);
  const rp=join(dir,'dist/api/routes.json'),pp=join(dir,'dist/auth/policies.json'),cp=join(dir,'dist/private-documentation/catalog.json');
  const routes=JSON.parse(readFileSync(rp,'utf8')),policies=JSON.parse(readFileSync(pp,'utf8')),catalog=JSON.parse(readFileSync(cp,'utf8'));
  for(const r of routes)if(enable.has(r.operationId)){r.register=true;policies[r.operationId].enabled=true;}
  for(const item of catalog.operations)if(enable.has(item.operationId))item.enabled=true;
  writeFileSync(rp,JSON.stringify(routes));writeFileSync(pp,JSON.stringify(policies));writeFileSync(cp,JSON.stringify(catalog));
  process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/fixture';
  process.env.CONNECT_DOCS_ENABLED='true';process.env.CONNECT_PLAYGROUND_ENABLED='true';process.env.CONNECT_DOCS_ORIGIN='https://docs.example.invalid';
  const load=name=>import(pathToFileURL(join(dir,'dist',name)).href);
  const {accountLogin,requireAccount,renewSession,revokeDevice}=await load('account-service.js');
  const {issueDocsLaunch,browserDocsScope}=await load('documentation-service.js');
  const {issueSecret,AccessError}=await load('auth/authorization.js');
  const {registerDocumentationRoutes}=await load('documentation-routes.js');
  ({pool}=await load('database.js'));
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  let tail=Promise.resolve();
  const run=work=>{const next=tail.then(()=>db.transaction(work));tail=next.catch(()=>{});return next;};
  const owner='apple:fixture-user',identity={ownerKey:owner,provider:'apple',issuer:'https://appleid.apple.com',subject:'fixture-user',email:'fixture@example.invalid'};
  let session=await run(tx=>accountLogin(tx,identity,{platform:'ios'}));
  const scope=await run(tx=>requireAccount(tx,'Bearer '+session.accessToken));
  assert.equal(scope.libraryID,session.libraryID);
  const rotated=await run(tx=>renewSession(tx,session.refreshToken));
  await assert.rejects(run(tx=>requireAccount(tx,'Bearer '+session.accessToken)),{code:'invalid_session'});
  session={...session,...rotated};
  const second=await run(tx=>accountLogin(tx,{...identity,ownerKey:'apple:other',subject:'other',email:'other@example.invalid'},{platform:'ios'}));
  assert.notEqual(second.libraryID,session.libraryID);
  const space=(await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[scope.libraryID])).rows[0].id;
  await run(async tx=>{
   await tx.query('INSERT INTO api_connections(id,"spaceID","ownerKey",name) VALUES($1,$2,$3,$4)',['c',space,owner,'fixture']);
   for(const [id,permissions] of Object.entries({rw:{documents:'read_write',blocks:'read_write'},wo:{documents:'write'}})){
    const {digest}=issueSecret();await tx.query('INSERT INTO api_keys(id,connection_id,name,masked_prefix,permissions,digest) VALUES($1,$2,$3,$4,$5::jsonb,$6)',[id,'c',id,'test',JSON.stringify(permissions),digest]);
   }
  });
  app=Fastify({logger:false});
  app.setErrorHandler((e,_req,reply)=>reply.code(e instanceof AccessError?e.status:500).send({error:{code:e.code??'internal_error'}}));
  // The route registrar must accept a disposable transaction runner. No pg pool
  // can access real data; default connection points to a closed localhost port.
  registerDocumentationRoutes(app,undefined,run);
  const origin='https://docs.example.invalid';
  const launch=async key=>{
   const r=await app.inject({method:'POST',url:'/internal/connections/c/keys/'+key+'/docs-launch',headers:{authorization:'Bearer '+session.accessToken}});
   assert.equal(r.statusCode,200,r.body);
   return new URL(r.json().url).hash.slice(1);
  };
  const exchange=async ticket=>{
   const r=await app.inject({method:'POST',url:'/docs/exchange',headers:{origin},payload:{ticket}});
   assert.equal(r.statusCode,200,r.body);
   return {path:r.json().path,cookie:String(r.headers['set-cookie']).split(';')[0]};
  };
  const call=(view,operation,parameters={},body,extra={})=>app.inject({method:'POST',url:view.path+'/execute/'+operation,headers:{origin,cookie:view.cookie,'x-penned-playground':'1','x-penned-playground-target':encodeURIComponent(JSON.stringify({parameters,query:{}})),...extra},...(body===undefined?{}:{payload:body})});
  const ticket=await launch('rw'),view=await exchange(ticket);
  assert.equal((await app.inject({method:'POST',url:'/docs/exchange',headers:{origin},payload:{ticket}})).statusCode,401);
  const home=await app.inject({method:'GET',url:view.path,headers:{cookie:view.cookie}});assert.equal(home.statusCode,200,home.body);
  let r=await call(view,'post_v1_documents',{}, {title:'Stage 12 playground fixture'},{'idempotency-key':'fixture-once'});
  assert.equal(r.statusCode,201,r.body);const doc=r.json().data;assert.equal(doc.title,'Stage 12 playground fixture');
  r=await call(view,'post_v1_documents',{}, {title:'Stage 12 playground fixture'},{'idempotency-key':'fixture-once'});
  assert.equal(r.json().data.id,doc.id);
  r=await call(view,'get_v1_documents_id',{id:doc.id});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().data.title,doc.title);
  assert.equal((await call(view,'get_v1_documents_id',{id:doc.id},undefined,{origin:'https://other.example.invalid'})).statusCode,403);
  assert.equal((await call(view,'get_v1_documents_id',{id:doc.id},undefined,{authorization:'Bearer fake'})).statusCode,400);
  const writeOnly=await exchange(await launch('wo'));
  assert.equal((await call(writeOnly,'get_v1_documents_id',{id:doc.id})).statusCode,403);
  assert.equal((await call({...view,cookie:writeOnly.cookie},'get_v1_documents_id',{id:doc.id})).statusCode,401);
  const readonly=await run(tx=>issueDocsLaunch(tx,scope,'c','rw',false));
  const readonlyView=await exchange(new URL(readonly.url).hash.slice(1));
  assert.equal((await call(readonlyView,'get_v1_documents_id',{id:doc.id})).statusCode,403);
  await run(tx=>tx.query("UPDATE api_keys SET digest=$2 WHERE id=$1",['rw',issueSecret().digest]));
  assert.equal((await call(view,'get_v1_documents_id',{id:doc.id})).statusCode,401);
  await run(tx=>revokeDevice(tx,scope,scope.deviceID));
  await assert.rejects(run(tx=>requireAccount(tx,'Bearer '+session.accessToken)),{code:'invalid_session'});
  assert.equal((await call(writeOnly,'post_v1_documents',{}, {title:'denied'})).statusCode,401);
  await tail;
  assert.equal((await db.query("SELECT count(*)::int AS n FROM documents WHERE title='Stage 12 playground fixture'")).rows[0].n,1);
 }finally{if(app)await app.close();if(pool)await pool.end();await db.close();rmSync(dir,{recursive:true,force:true});}
});
