import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,cpSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import Fastify from 'fastify';
test('HTTP dispatcher authenticates, projects, persists idempotency and completes asynchronous operations',async()=>{
 const backend=fileURLToPath(new URL('../',import.meta.url));
 const dir=mkdtempSync(join(backend,'.stage5-http-'));
 const db=new PGlite();let app,pool;
 try{
  // Fixture only. Generated source and its disabled routes/policies remain unchanged.
  cpSync(join(backend,'dist'),join(dir,'dist'),{recursive:true,filter:path=>!['documentation','private-documentation'].some(name=>path===join(backend,'dist',name))});
  const enable=new Set(['get_v1_styles','post_v1_styles_id_apply','post_v1_documents','get_v1_documents_id','post_v1_documents_id_duplicate','get_v1_operations_id']);
  const rp=join(dir,'dist/api/routes.json'),pp=join(dir,'dist/auth/policies.json');
  const routes=JSON.parse(readFileSync(rp,'utf8')),policies=JSON.parse(readFileSync(pp,'utf8'));
  for(const r of routes)if(enable.has(r.operationId)){r.register=true;policies[r.operationId].enabled=true;}
  writeFileSync(rp,JSON.stringify(routes));writeFileSync(pp,JSON.stringify(policies));
  // The default pool will never connect: all fixture operations use the isolated PostgreSQL transaction runner.
  process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/fixture';
  const {registerRoutes,processNextOperation}=await import(pathToFileURL(join(dir,'dist/api/routes.js')).href);
  const {issueSecret,AccessError}=await import(pathToFileURL(join(dir,'dist/auth/authorization.js')).href);
  ({pool}=await import(pathToFileURL(join(dir,'dist/database.js')).href));
  const schema=readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;');
  await db.exec(schema);
  const rw={documents:'read_write',blocks:'read_write',styles:'read'},wo={documents:'write'},ro={documents:'read'};
  const keys={rw:issueSecret(),wo:issueSecret(),ro:issueSecret()};
  await db.transaction(async tx=>{
   await tx.query('INSERT INTO libraries(id,"ownerKey","createdAt") VALUES($1,$2,now())',['l','owner']);
   await tx.query('INSERT INTO accounts(owner_key,purchase_token) VALUES($1,$2)',['owner',randomUUID()]);
   await tx.query('INSERT INTO spaces(id,"libraryID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',['s','l','Space']);
   await tx.query('INSERT INTO api_connections(id,"spaceID","ownerKey",name) VALUES($1,$2,$3,$4)',['c','s','owner','fixture']);
   for(const [id,grant] of Object.entries({rw,wo,ro}))await tx.query('INSERT INTO api_keys(id,connection_id,name,masked_prefix,permissions,digest) VALUES($1,$2,$3,$4,$5::jsonb,$6)',[id,'c',id,'test',JSON.stringify(grant),keys[id].digest]);
  });
  // Serialize transactions in this single embedded PostgreSQL instance, like an isolated connection pool.
  let tail=Promise.resolve();
  const runner=work=>{const next=tail.then(()=>db.transaction(work));tail=next.catch(()=>{});return next;};
  app=Fastify({logger:false});
  app.setErrorHandler((e,_req,reply)=>reply.code(e instanceof AccessError?e.status:500).send({error:{code:e.code??'internal_error'}}));
  registerRoutes(app,undefined,runner);
  const req=(method,url,key,payload,headers={})=>app.inject({method,url,headers:{authorization:'Bearer '+keys[key].secret,...headers},...(payload===undefined?{}:{payload})});
  let res=await req('GET','/v1/styles','rw');assert.equal(res.statusCode,200,res.body);assert.ok(res.json().data.some(r=>r.id==='theme-lunarClouds'));
  assert.equal((await req('GET','/v1/styles/theme-lunarClouds','rw')).statusCode,404);
  assert.equal((await req('POST','/v1/documents','ro',{title:'no'})).statusCode,403);
  res=await req('POST','/v1/documents','wo',{title:'private'});
  assert.equal(res.statusCode,201,res.body);const ack=res.json().data;assert.ok(ack.id);assert.ok(ack.revision);assert.equal('title'in ack,false);assert.equal('tipTapJSON'in ack,false);
  res=await req('POST','/v1/documents','rw',{title:'Original'},{'idempotency-key':'create-once'});
  assert.equal(res.statusCode,201,res.body);const original=res.json().data;assert.equal(original.title,'Original');
  const replay=await req('POST','/v1/documents','rw',{title:'Original'},{'idempotency-key':'create-once'});assert.equal(replay.json().data.id,original.id);
  assert.equal((await req('POST','/v1/documents','rw',{title:'different'},{'idempotency-key':'create-once'})).statusCode,409);
  res=await req('GET','/v1/documents/'+original.id+'?fields=id,title','rw');assert.deepEqual(res.json().data,{id:original.id,title:'Original'});
  const path='/v1/documents/'+original.id+'/duplicate';
  res=await req('POST',path,'rw',{}, {prefer:'respond-async'});assert.equal(res.statusCode,202,res.body);const automaticOp=res.json().data.operationID;assert.ok(automaticOp);
  res=await req('POST',path,'rw',{}, {prefer:'respond-async','idempotency-key':'copy-once'});assert.equal(res.statusCode,202,res.body);const op=res.json().data.operationID;
  assert.notEqual(op,automaticOp,'Separate creation intentions must receive separate server-assigned operation IDs');
  const receipt='/v1/operations/'+op;
  assert.equal((await req('GET',receipt,'rw')).json().data.status,'pending');
  assert.equal((await req('GET',receipt,'wo')).statusCode,404);
  assert.equal(await processNextOperation(undefined,runner),true);
  assert.equal(await processNextOperation(undefined,runner),true);
  const automatic=(await req('GET','/v1/operations/'+automaticOp,'rw')).json().data;
  assert.equal(automatic.status,'completed');assert.notEqual(automatic.result.data.id,original.id);
  res=await req('GET',receipt,'rw');assert.equal(res.statusCode,200,res.body);assert.equal(res.json().data.status,'completed',res.body);assert.notEqual(res.json().data.result.data.id,original.id);
  assert.notEqual(res.json().data.result.data.id,automatic.result.data.id);
  const repeat=await req('POST',path,'rw',{}, {prefer:'respond-async','idempotency-key':'copy-once'});assert.equal(repeat.json().data.operationID,op);
  assert.equal(await processNextOperation(undefined,runner),false);
  assert.equal((await req('GET','/v1/documents/'+original.id,'wo')).statusCode,403);
  await runner(async tx=>tx.query('UPDATE api_keys SET revoked_at=now() WHERE id=$1',['rw']));
  assert.equal((await req('GET',receipt,'rw')).statusCode,401);
  await tail;
 }finally{if(app)await app.close();if(pool)await pool.end();await db.close();rmSync(dir,{recursive:true,force:true});}
});
