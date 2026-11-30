import {readFileSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import type {PoolClient} from 'pg';
import {transaction as defaultTransaction} from '../database.js';
import {requireAccount} from '../account-service.js';
import {authorize, operationPolicy, AccessError} from '../auth/authorization.js';
import {handlers} from '../api/handlers.js';
import {dispatchRegisteredOperation} from '../api/routes.js';
import {admitRequest,finishRequest} from '../connection-usage.js';
import {parse} from '../api/behavior.js';
import {requireGrant, lockSpace, documentRow} from '../resource-scope.js';
import type {DownstreamServices} from '../api/downstream.js';
import {seal, unseal, secretKey} from '../sync-policy.js';
import {runDomainAction, domainActionIDs} from './domain.js';
import {attachmentAction} from './attachments.js';
import {resolveActionInputs,resolveDomainInputs} from './action-inputs.js';
import {APIActions, type Request as APIRequest} from '../automation/api.js';
import {ShortcutRepository} from '../automation/repository.js';
import {registerShortcutRoutes, type Principal, type Access} from '../automation/service.js';
import {networkActions} from '../automation/network.js';
import {ActionEngine} from '../automation/runtime.js';
import {ActionError, assertJSON, record, type Registry, type Host, type Definition, type Invocation, type Values, type Shortcut} from '../automation/types.js';
const registry=JSON.parse(readFileSync(new URL('../automation/registry.json',import.meta.url),'utf8')) as Registry;
const operations=JSON.parse(readFileSync(new URL('../automation/operations.json',import.meta.url),'utf8')).operations;
const definitions=new Map(registry.actions.map(d=>[d.id,d]));
const grants=Object.fromEntries(['documents','blocks','folders','daily_notes','tasks','templates','collections','attachments','tags','styles','search','published_documents','shortcuts'].map(k=>[k,'read_write']));
type Scope=Awaited<ReturnType<typeof authorize>>;
type Bound=Principal&{scope:Scope; authorization:string; nativeAccount:boolean};
const fingerprint=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const string=(v:unknown)=>{if(typeof v!=='string'||!v||v.length>4096)throw new AccessError(422,'invalid_parameter');return v;};
const jsonObject=(v:unknown):Record<string,any>=>{assertJSON(v);if(!record(v))throw new AccessError(422,'invalid_parameters');return v;};
async function once(db:PoolClient,p:Bound,key:string,hash:string,work:()=>Promise<any>){
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['automation:'+p.context.spaceID+':'+p.id+':'+key]);
 const old=(await db.query('SELECT result,request_hash FROM automation_action_receipts WHERE space_id=$1 AND principal=$2 AND request_key=$3',[p.context.spaceID,p.id,key])).rows[0];
 if(old){if(old.request_hash!==hash)throw new AccessError(409,'idempotency_key_conflict');return old.result;}
 const result=JSON.parse(JSON.stringify(await work()??null));assertJSON(result);
 await db.query('INSERT INTO automation_action_receipts(space_id,principal,request_key,request_hash,result) VALUES($1,$2,$3,$4,$5::jsonb)',[p.context.spaceID,p.id,key,hash,JSON.stringify(result)]);return result;
}

async function authenticate(request:FastifyRequest,access:Access,nativeAccount:boolean,runTransaction=defaultTransaction):Promise<Bound>{
 return runTransaction(async db=>{
  let scope:Scope;
  if(nativeAccount){
   const account=await requireAccount(db,request.headers.authorization),spaceID=string((request.params as any).spaceID);
   scope={spaceID,libraryID:account.libraryID,ownerKey:account.ownerKey,keyId:'native:'+account.ownerKey,connectionId:'native',permissions:grants};
   await lockSpace(db,scope);
  }else{
   scope=await authorize(db,request.headers.authorization,'get_v1_capabilities');
   requireGrant(scope,'shortcuts',['read','executionRead'].includes(access)?'read':'write');
  }
  return {id:scope.keyId,scope,authorization:request.headers.authorization!,nativeAccount,
   authorizationHash:fingerprint({permissions:scope.permissions,libraryID:scope.libraryID,spaceID:scope.spaceID}),
   readDefinitions:scope.permissions.shortcuts==='read'||scope.permissions.shortcuts==='read_write',
   context:{accountID:scope.ownerKey,spaceID:scope.spaceID,environment:'backend',online:true,foreground:false}};
 });
}
async function current(db:PoolClient,p:Bound):Promise<Scope>{
 if(p.nativeAccount){const a=await requireAccount(db,p.authorization);if(a.ownerKey!==p.context.accountID||a.libraryID!==p.scope.libraryID)throw new AccessError(403,'account_changed');await lockSpace(db,p.scope);return p.scope;}
 const s=await authorize(db,p.authorization,'get_v1_capabilities');
 if(s.keyId!==p.id||s.spaceID!==p.context.spaceID||fingerprint({permissions:s.permissions,libraryID:s.libraryID,spaceID:s.spaceID})!==p.authorizationHash)throw new AccessError(403,'authorization_changed');return s;
}
async function changed(db:PoolClient,spaceID:string,id:string,operation:'save'|'delete'){
 // The additive automation_sync_shortcut trigger appends to the existing ledger
 // in the same transaction, including native row-batch writes and deletions.
}

export function registerAutomation(app:FastifyInstance,services:DownstreamServices,runTransaction=defaultTransaction){
 const transaction=runTransaction;
 const bind=(request:FastifyRequest,access:Access,nativeAccount:boolean)=>authenticate(request,access,nativeAccount,runTransaction);
 const admissions=new WeakMap<FastifyRequest,Awaited<ReturnType<typeof admitRequest>>>();
 const externalRoute=(url:string)=>/^\/v1\/(shortcuts|shortcut-executions)(?:\/|\?|$)/.test(url);
 app.addHook('onRequest',async(req,reply)=>{if(!externalRoute(req.url))return;const a=await transaction(db=>admitRequest(db,req.headers.authorization));admissions.set(req,a);if(!a.allowed){reply.header('Retry-After',String(a.retryAfter));throw new AccessError(429,'rate_limit_exceeded');}});
 app.addHook('onResponse',async(req,reply)=>{const a=admissions.get(req);if(!a)return;admissions.delete(req);await finishRequest(a,reply.statusCode<400,transaction);});
 const repository=new ShortcutRepository(transaction,registry,changed);
 const dispatch=async(p:Bound,r:APIRequest)=>transaction(async db=>{
  const s=await current(db,p),d=handlers[r.operationID];if(!d)throw new AccessError(422,'operation_unavailable');
  if(!p.nativeAccount){const policy=operationPolicy(r.operationID);if(!policy?.enabled)throw new AccessError(403,'operation_unavailable');for(const g of policy.requirements)requireGrant(s,g.category,g.action as 'read'|'write');}
  const definition=operations.find((o:any)=>o.operationId===r.operationID);if(!definition)throw new AccessError(422,'operation_unavailable');
  const match=definition.path.split('/').filter(Boolean),actual=r.path.split('/').filter(Boolean),params:Record<string,string>={};
  if(match.length!==actual.length)throw new AccessError(422,'invalid_api_path');
  match.forEach((v:string,i:number)=>{const m=/^\{(.+)\}$/.exec(v);if(m)params[m[1]]=decodeURIComponent(actual[i]);else if(v!==actual[i])throw new AccessError(422,'invalid_api_path');});
  const body={...(r.body??{})};
  const documentID=params.documentId??(r.operationID.includes('documents')?params.id:undefined);
  if(!['GET','HEAD'].includes(definition.method)&&documentID&&body.revision===undefined){const doc=await documentRow(db,s,documentID,r.operationID==='post_v1_documents_id_restore');body.revision=String(doc.revision);}
  if(!['GET','HEAD'].includes(definition.method))await resolveActionInputs(db,s,r.operationID,params,body);
  // Schemas which do not accept revision (create/duplicate) remain unchanged.
  if(body.revision!==undefined&&'shape'in d.schema&&!Object.hasOwn((d.schema as any).shape,'revision'))delete body.revision;
  const b=parse(d.schema,body),q=Object.fromEntries(Object.entries(r.query).map(([k,v])=>[k,String(v)]));
  if(!p.nativeAccount){
   const request={body:b,headers:{...(r.idempotencyKey?{'idempotency-key':r.idempotencyKey}:{})},isMultipart:()=>false} as unknown as FastifyRequest;
   const result=await dispatchRegisteredOperation(db,r.operationID,s,request,params,q,services);
   if(result.binary)throw new AccessError(422,'binary_requires_attachment_download');return result.body;
  }
  const run=async()=>{const data=await d.run({db,s,p:params,q,b,mutation:!['GET','HEAD'].includes(definition.method),services});if(data?.stream)throw new AccessError(422,'binary_requires_attachment_download');return JSON.parse(JSON.stringify({data}));};
  return ['GET','HEAD'].includes(definition.method)?run():once(db,p,r.idempotencyKey??randomUUID(),fingerprint({operation:r.operationID,path:r.path,body:r.body}),run);
 });
 const extensions=(p:Bound)=>({...Object.fromEntries([...domainActionIDs].map(id=>[id,async(parameters:Values,i:Invocation)=>transaction(async db=>{
  const s=await current(db,p),body={...parameters,...(parameters.body as any??{})};delete body.body;delete body.taskID;
  if(id==='blocks.copy'){body.documentID=body.targetDocumentID??body.documentID;delete body.targetDocumentID;}
  if(id==='tasks.move'){
   const task=await import('../resource-tasks.js').then(m=>m.taskRow(db,s,string(parameters.taskID)));
   body.occurrenceID??=task.metadataJSON.occurrenceID;body.sourceRevision??=String((await documentRow(db,s,task.documentID)).revision);
  }
  if(parameters.documentID&&body.revision===undefined)body.revision=String((await documentRow(db,s,string(parameters.documentID))).revision);
  await resolveDomainInputs(db,s,body);
  if(id==='blocks.copy'&&body.documentID!==parameters.documentID)body.targetRevision??=String((await documentRow(db,s,string(body.documentID))).revision);
  return once(db,p,i.idempotencyKey,fingerprint({id,parameters}),()=>runDomainAction(db,s,id,{...parameters,body},services,p.nativeAccount));
 })])),
 'attachments.upload':async(parameters:Values,i:Invocation)=>transaction(async db=>{const s=await current(db,p);return once(db,p,i.idempotencyKey,fingerprint(parameters),()=>attachmentAction(db,s,'attachments.upload',parameters,services));}),
 'attachments.download':async(parameters:Values)=>transaction(async db=>attachmentAction(db,await current(db,p),'attachments.download',parameters,services))});
 const host=(p:Bound):Host=>{
  const api=new APIActions(operations,{request:r=>dispatch(p,r)},extensions(p));
  let allowedOrigin:string|undefined;
  const network=networkActions({
   authorize:async(url,i)=>{await transaction(async db=>{await current(db,p);const r=await db.query('SELECT 1 FROM automation_network_grants WHERE space_id=$1 AND principal=$2 AND shortcut_id=$3 AND origin=$4',[p.context.spaceID,p.id,i.shortcutID,url.origin]);if(!r.rowCount)throw new ActionError('network_permission_denied');allowedOrigin=url.origin;});},
   credential:async(id,i)=>transaction(async db=>{await current(db,p);const r=await db.query('SELECT c.encrypted,c.origin FROM automation_credentials c JOIN automation_credential_grants g ON g.credential_id=c.id WHERE c.id=$1 AND c.space_id=$2 AND g.principal=$3 AND g.shortcut_id=$4',[id,p.context.spaceID,p.id,i.shortcutID]);if(!r.rowCount||r.rows[0].origin!==allowedOrigin)throw new ActionError('credential_permission_denied');return JSON.parse(unseal(r.rows[0].encrypted,secretKey('AUTOMATION_CREDENTIAL_KEY'),p.context.spaceID+':'+id));})
  });
  return {supports:d=>d.availability!=='unavailable'&&(d.executionType!=='native')&&(d.executionType!=='pennedAPI'||api.available(d)),
   authorize:async(d,i)=>{await transaction(async db=>{const s=await current(db,p);if(!p.nativeAccount)requireGrant(s,'shortcuts','write');});},
   confirm:async(_d,i)=>{const shortcut=await repository.get(p.context,i.shortcutID);return (shortcut.settings as any).allowDestructive===true;},
   api:(d,v,i)=>api.execute(d,v,i),native:async()=>{throw new ActionError('foreground_required');},network,
   loadShortcut:async(id)=>{const s=await repository.get(p.context,id);if(!p.nativeAccount&&(s.settings as any).allowsExternalExecution!==true)throw new ActionError('external_execution_denied');return s;},
   loadButton:async(documentID,blockID)=>{const config=await transaction(async db=>{const s=await current(db,p);requireGrant(s,'blocks','read');const doc=await documentRow(db,s,documentID);let config:any;const visit=(n:any)=>{if(n.type==='automationButton'&&n.attrs?.id===blockID)config=n.attrs.configuration;for(const c of n.content??[])visit(c);};visit(doc.tipTapJSON);if(!config)throw new ActionError('button_not_found');return config;});if(config.mode==='linked')return repository.get(p.context,string(config.shortcutID));return config.sequence as Shortcut;}};
 };
 for(const nativeAccount of [true,false]){
  const prefix=nativeAccount?'/internal/automation/spaces/:spaceID':'/v1';
  registerShortcutRoutes(app,{registry,repository,transaction,authenticate:(r,a)=>bind(r,a,nativeAccount),host:p=>host(p as Bound),authorizeExecution:async(p,s)=>{if(!(p as Bound).nativeAccount&&s.settings.allowsExternalExecution!==true)throw new ActionError('external_execution_denied');}},prefix);
 }
 app.get('/internal/automation/spaces/:spaceID/registry',async req=>{await bind(req,'read',true);return {data:registry};});
 app.post('/internal/automation/spaces/:spaceID/action',async req=>{
  const p=await bind(req,'execute',true),b=jsonObject(req.body);
  const d=definitions.get(string(b.actionID));if(!d||!['pennedAPI','network'].includes(d.executionType)||d.availability==='unavailable')throw new AccessError(422,'action_unavailable');
  const key=string(b.idempotencyKey);
  const invocation={executionID:string(b.executionID),shortcutID:string(b.shortcutID),stepID:string(b.stepID),invocationID:string(b.invocationID),idempotencyKey:key,context:p.context,signal:new AbortController().signal};
  const h=host(p);const result=await (d.executionType==='network'?h.network(d,b.parameters,invocation):h.api(d,b.parameters,invocation));
  return {data:result};
 });
 app.get('/internal/automation/spaces/:spaceID/credentials',async req=>{const p=await bind(req,'read',true);return {data:await transaction(async db=>(await db.query('SELECT id,label,origin FROM automation_credentials WHERE space_id=$1 ORDER BY label,id',[p.context.spaceID])).rows)};});
 app.get('/internal/automation/spaces/:spaceID/shortcuts/:shortcutID/permissions',async req=>{
  const p=await bind(req,'read',true),shortcutID=string((req.params as any).shortcutID);await repository.get(p.context,shortcutID);
  return {data:await transaction(async db=>{await current(db,p);return {origins:(await db.query('SELECT origin FROM automation_network_grants WHERE space_id=$1 AND principal=$2 AND shortcut_id=$3',[p.context.spaceID,p.id,shortcutID])).rows.map(r=>r.origin),credentialIDs:(await db.query('SELECT g.credential_id FROM automation_credential_grants g JOIN automation_credentials c ON c.id=g.credential_id WHERE c.space_id=$1 AND g.principal=$2 AND g.shortcut_id=$3',[p.context.spaceID,p.id,shortcutID])).rows.map(r=>r.credential_id)};})};
 });
 app.post('/internal/automation/spaces/:spaceID/credentials',async req=>{
  const p=await bind(req,'write',true),b=jsonObject(req.body);const id=randomUUID(),origin=new URL(string(b.origin)).origin;
  if(!origin.startsWith('https://')||!record(b.headers)||Object.values(b.headers).some(v=>typeof v!=='string'||/[\r\n]/.test(v)))throw new AccessError(422,'invalid_credential');
  const encrypted=seal(JSON.stringify(b.headers),secretKey('AUTOMATION_CREDENTIAL_KEY'),p.context.spaceID+':'+id);
  await transaction(async db=>{await current(db,p);await db.query('INSERT INTO automation_credentials(id,space_id,label,origin,encrypted) VALUES($1,$2,$3,$4,$5)',[id,p.context.spaceID,string(b.label),origin,encrypted]);});return {data:{id,label:b.label,origin}};
 });
 app.delete('/internal/automation/spaces/:spaceID/credentials/:id',async req=>{const p=await bind(req,'write',true);await transaction(async db=>{await current(db,p);await db.query('DELETE FROM automation_credentials WHERE id=$1 AND space_id=$2',[(req.params as any).id,p.context.spaceID]);});return {data:{deleted:true}};});
 app.put('/internal/automation/spaces/:spaceID/shortcuts/:shortcutID/permissions',async req=>{
  const p=await bind(req,'write',true),b=jsonObject(req.body),shortcutID=string((req.params as any).shortcutID);await repository.get(p.context,shortcutID);
  const principal=b.principal===undefined?p.id:string(b.principal);
  await transaction(async db=>{await current(db,p);if(principal!==p.id){const key=await db.query('SELECT k.id FROM api_keys k JOIN api_connections c ON c.id=k.connection_id WHERE k.id=$1 AND c."spaceID"=$2 AND k.revoked_at IS NULL AND c.revoked_at IS NULL',[principal,p.context.spaceID]);if(!key.rowCount)throw new AccessError(404,'key_not_found');}
   await db.query('DELETE FROM automation_network_grants WHERE space_id=$1 AND principal=$2 AND shortcut_id=$3',[p.context.spaceID,principal,shortcutID]);
   for(const origin of b.origins??[]){const u=new URL(string(origin));if(u.protocol!=='https:'||u.origin!==origin)throw new AccessError(422,'invalid_origin');await db.query('INSERT INTO automation_network_grants VALUES($1,$2,$3,$4)',[p.context.spaceID,principal,shortcutID,origin]);}
   await db.query('DELETE FROM automation_credential_grants WHERE principal=$1 AND shortcut_id=$2 AND credential_id IN(SELECT id FROM automation_credentials WHERE space_id=$3)',[principal,shortcutID,p.context.spaceID]);
   for(const id of b.credentialIDs??[]){const r=await db.query('INSERT INTO automation_credential_grants SELECT id,$2,$3 FROM automation_credentials WHERE id=$1 AND space_id=$4 RETURNING credential_id',[id,principal,shortcutID,p.context.spaceID]);if(!r.rowCount)throw new AccessError(404,'credential_not_found');}
  });return {data:{saved:true}};
 });
}
