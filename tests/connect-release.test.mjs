import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';

const json=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/fixture';
const {registerRoutes,hasRegisteredAsyncRoutes}=await import('../dist/api/routes.js');
const {handlers}=await import('../dist/api/handlers.js');
const {AccessError}=await import('../dist/auth/authorization.js');
const {pool}=await import('../dist/database.js');
const routes=json('dist/api/routes.json'),policies=json('dist/auth/policies.json');

test('Connect release has implemented routes, matching permissions, async work and generated documentation',()=>{
 const enabled=routes.filter(r=>r.register);
 assert.ok(enabled.length>0,'Connect must not deploy with an empty route registry');
 assert.equal(hasRegisteredAsyncRoutes(),true);
 for(const r of routes){
  const p=policies[r.operationId];
  assert.equal(p.enabled,r.register,r.operationId);
  if(!r.register)continue;
  assert.notEqual(p.availability,'native_only',r.operationId);
  assert.equal(r.dependency,null,r.operationId);
  assert.ok(handlers[r.operationId]||r.handler==='operationReceipt',r.operationId);
 }
 const catalog=json('dist/documentation/catalog.json').operations;
 const registeredIDs=new Set(routes.map(r=>r.operationId));
 assert.equal(new Set(catalog.map(x=>x.operationId)).size,catalog.length,'Published operation IDs must be unique');
 assert.deepEqual(catalog.filter(x=>registeredIDs.has(x.operationId)).map(x=>x.operationId).sort(),enabled.map(x=>x.operationId).sort());
});

test('complete Connect and native route registration succeeds and every external operation rejects anonymous requests',async()=>{
 const profile=json('deployment/profiles.json').connect;
 const previous={...process.env};
 Object.assign(process.env,profile,{CONNECT_DOCS_ORIGIN:'https://api.example.invalid',CONNECT_API_ORIGIN:'https://api.example.invalid'});
 const app=Fastify({logger:false});
 const run=work=>work({query:()=>{throw new Error('Anonymous request must not query the database');}});
 try{
  const {registerAccountRoutes}=await import('../dist/account-routes.js');
  const {registerConnectionRoutes}=await import('../dist/connection-routes.js');
  const {registerAutomation}=await import('../dist/automation-integration/integration.js');
  const {registerSyncRoutes}=await import('../dist/sync-routes.js');
  const {registerMigrationRoutes}=await import('../dist/migration-routes.js');
  const {registerDocumentationRoutes}=await import('../dist/documentation-routes.js');
  app.setErrorHandler((e,_req,reply)=>reply.code(e instanceof AccessError?e.status:500).send({error:{code:e.code??e.message}}));
  registerAccountRoutes(app);
  registerConnectionRoutes(app);
  await app.register(multipart,{attachFieldsToBody:false});
  registerAutomation(app,{},run);
  await registerSyncRoutes(app,{});
  registerMigrationRoutes(app,undefined);
  registerRoutes(app,{},run);
  registerDocumentationRoutes(app,{},run);
  await app.ready();
  for(const r of routes.filter(r=>r.register)){
   const response=await app.inject({method:r.method,url:r.url.replace(/:[^/]+/g,'fixture')});
   assert.equal(response.statusCode,401,r.operationId+': '+response.body);
  }
  const docs=await app.inject({method:'GET',url:'/docs/start'});
  assert.equal(docs.statusCode,200,docs.body);
 }finally{
  await app.close();
  await pool.end();
  for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];
  Object.assign(process.env,previous);
 }
});
