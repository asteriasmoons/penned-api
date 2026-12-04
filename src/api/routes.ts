import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {PoolClient} from 'pg';
import {randomUUID} from 'node:crypto';
import {runPublicContentOperation,publicResponseView,assertPublicContentMutation} from '../public-content-boundaries.js';
import {authorize,authorizeJobKey,operationPolicy,AccessError} from '../auth/authorization.js';
import {transaction} from '../database.js';
import {admitRequest,finishRequest} from '../connection-usage.js';
import {requireService,type DownstreamServices,type UploadInput,type BinaryResult} from './downstream.js';
import {handlers,type Context} from './handlers.js';
import {parse,id,listResult,selected,acknowledgment,idempotent,fingerprint,safetyLimit} from './behavior.js';
import {readFileSync} from 'node:fs';
type Scope=Awaited<ReturnType<typeof authorize>>;
type Route={operationId:string;method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE'|'HEAD';url:string;handler:string|null;register:boolean;status:string};
type Result={status:number;body:any;binary?:BinaryResult};
const routes:Route[]=JSON.parse(readFileSync(new URL('./routes.json',import.meta.url),'utf8'));
const routeByID=new Map(routes.map(r=>[r.operationId,r]));
function validQuery(raw:unknown,operation:string,mutation:boolean):Record<string,string>{
 const d=handlers[operation];const query=(raw??{}) as Record<string,unknown>;
 const allowed=new Set(['fields',...(d?.queries??[]),...(d?.list?['offset','limit','sort','order','createdFrom','createdTo','modifiedFrom','modifiedTo',...d.list]:[])]);
 if(mutation)allowed.delete('fields');
 for(const [key,value] of Object.entries(query))if(!allowed.has(key)||typeof value!=='string'||value.length>4096)throw new AccessError(422,'invalid_query_parameter');
 const q=query as Record<string,string>;
 if(q.limit!==undefined&&(!/^\d+$/.test(q.limit)||Number(q.limit)<1||Number(q.limit)>safetyLimit))throw new AccessError(422,'invalid_limit');
 return q;
}
function canReadBack(s:Scope,operation:string){return (operationPolicy(operation)?.requirements??[]).every(r=>r.action!=='write'||['read','read_write'].includes(s.permissions[r.category]));}
function writeResult(result:any){const out:any=acknowledgment(result);if(Array.isArray(result?.blockIDs))out.blockIDs=result.blockIDs.filter((v:any)=>typeof v==='string');if(Array.isArray(result?.results))out.results=result.results.map((r:any)=>({index:r.index,status:r.status,...(r.code?{code:r.code}:{})}));return out;}
async function execute(c:Context,operation:string,minimal:boolean):Promise<Result>{
 return runPublicContentOperation(async()=>{
 const result=await executePublic(c,operation,minimal);
 return result.binary?result:{...result,body:publicResponseView(result.body)};
 });
}
async function executePublic(c:Context,operation:string,minimal:boolean):Promise<Result>{
 const d=handlers[operation];if(!d)throw new AccessError(503,'operation_unavailable');
 if(operation==='post_v1_documents'&&c.b.tipTapJSON)assertPublicContentMutation(null,c.b.tipTapJSON);
 const result=await d.run(c);
 if(d.transport==='binary'&&result?.stream)return {status:200,body:null,binary:result};
 if(d.transport==='binary')return {status:200,body:{data:result}};
 if(c.mutation&&c.b.mode==='signed'&&result?.uploadID)return {status:201,body:{data:result}};
 if(!c.mutation){
  if(d.list){if(!Array.isArray(result))throw new Error('list_handler_contract');return {status:200,body:listResult(result,c.q,d.list)};}
  if(result&&Array.isArray(result.data))return {status:200,body:{...result,data:selected(result.data,c.q.fields)}};
  return {status:200,body:{data:selected(result,c.q.fields)}};
 }
 let data=writeResult(result);let extra:any=undefined;
 if(d.readback){
  const p={...c.p};
  if(operation.includes('_fields')||operation.includes('_views')||operation.includes('_entries'))p.itemId=result?.id??result?.documentID??p.itemId;
  else if(operation.includes('_blocks'))p.blockId=result?.blockID??p.blockId;
  else if(result?.id)p.id=result.id;
  const authorized=canReadBack(c.s,operation)&&!minimal;
  // Internal metadata read for acknowledgment revisions, never returned as resource content to write-only keys.
  const scope=authorized?c.s:{...c.s,permissions:Object.fromEntries(Object.entries(c.s.permissions).map(([k,v])=>[k,v==='write'?'read_write':v]))};
  try{
   const row=await d.readback({...c,p,s:scope,mutation:false});
   if(authorized){data=row;if(result?.documentIDs)extra={documentIDs:result.documentIDs};}
   else if(row?.revision!=null)data.revision=String(row.revision);
  }catch(error){if(!(error instanceof AccessError)||![403,404].includes(error.status))throw error;}
 }
 const created=Object.fromEntries(['pageBlockID','parentDocumentID','parentRevision','blockIDs','createdBlocks'].filter(key=>result?.[key]!==undefined).map(key=>[key,result[key]]));
 return {status:routeByID.get(operation)?.method==='POST'&&(/_duplicate$|_save_copy$|_instantiate$/.test(operation)||!c.p.id&&!c.p.blockId)?201:200,body:{data,...(extra||Object.keys(created).length?{operation:{...extra,...created}}:{})}};
}
async function receipt(db:PoolClient,s:Scope,id:string):Promise<Result>{
 const r=(await db.query('SELECT * FROM api_operations WHERE id=$1 AND key_id=$2 AND connection_id=$3 AND space_id=$4',[id,s.keyId,s.connectionId,s.spaceID])).rows[0];
 if(!r)throw new AccessError(404,'operation_not_found');
 await authorizeJobKey(db,s.keyId,r.operation_id);
 if(r.grant_hash!==fingerprint(s.permissions))throw new AccessError(404,'operation_not_found');
 return {status:200,body:{data:{id:r.id,status:r.status,createdAt:r.created_at,updatedAt:r.updated_at,...(r.status==='completed'?{result:r.result_json}:{}),...(r.status==='failed'?{error:{code:r.error_code}}:{})}}};
}
async function enqueue(c:Context,operation:string,minimal:boolean):Promise<Result>{
 const operationID=randomUUID();
 await c.db.query('INSERT INTO api_operations(id,key_id,connection_id,space_id,operation_id,request_json,grant_hash) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',[operationID,c.s.keyId,c.s.connectionId,c.s.spaceID,operation,JSON.stringify({p:c.p,q:c.q,b:c.b,minimal}),fingerprint(c.s.permissions)]);
 return {status:202,body:{data:{operationID,status:'pending'}}};
}
async function executeTracked(c:Context,operation:string,minimal:boolean):Promise<Result>{
 const operationID=randomUUID();
 await c.db.query("INSERT INTO api_operations(id,key_id,connection_id,space_id,operation_id,request_json,grant_hash,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,'processing')",[operationID,c.s.keyId,c.s.connectionId,c.s.spaceID,operation,JSON.stringify({p:c.p,q:c.q,b:{},minimal,requestHash:fingerprint(c.b)}),fingerprint(c.s.permissions)]);
 const result=await execute(c,operation,minimal);
 const body={...result.body,operation:{...result.body?.operation,operationID,status:'completed'}};
 await c.db.query("UPDATE api_operations SET status='completed',result_json=$2::jsonb,updated_at=now() WHERE id=$1",[operationID,JSON.stringify(body)]);
 return {...result,body};
}
// Only called by the future verified backend worker. Transactions and row locks prevent repeated effects.
export function hasRegisteredAsyncRoutes(){return routes.some(r=>r.register&&handlers[r.operationId]?.async);}
export async function processNextOperation(services?:DownstreamServices,runTransaction:typeof transaction=transaction):Promise<boolean>{
 const token=randomUUID();
 const job=await runTransaction(async db=>{
  const r=(await db.query("SELECT id FROM api_operations WHERE (status='pending' AND (lease_until IS NULL OR lease_until<=now())) OR (status='processing' AND lease_until<now()) ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];if(!r)return null;
  await db.query("UPDATE api_operations SET status='processing',claim_token=$2,attempts=attempts+1,lease_until=now()+interval '5 minutes',updated_at=now() WHERE id=$1",[r.id,token]);return r.id as string;
 });if(!job)return false;
 await runTransaction(async db=>{
  const row=(await db.query("SELECT * FROM api_operations WHERE id=$1 AND status='processing' AND claim_token=$2 FOR UPDATE",[job,token])).rows[0];if(!row)return;
  await db.query('SAVEPOINT api_job_work');
  try{
   const s=await authorizeJobKey(db,row.key_id,row.operation_id);
   if(s.connectionId!==row.connection_id||s.spaceID!==row.space_id||fingerprint(s.permissions)!==row.grant_hash)throw new AccessError(403,'operation_authorization_changed');
   const route=routeByID.get(row.operation_id);if(!route?.register||!handlers[row.operation_id]?.async)throw new AccessError(503,'operation_unavailable');
   const r=row.request_json,b=parse(handlers[row.operation_id].schema,r.b);
   const result=await execute({db,s,p:r.p,q:r.q,b,mutation:true,services},row.operation_id,r.minimal);
   await db.query("UPDATE api_operations SET status='completed',result_json=$2::jsonb,updated_at=now(),lease_until=NULL,claim_token=NULL WHERE id=$1",[job,JSON.stringify(result.body)]);
   await db.query('RELEASE SAVEPOINT api_job_work');
  }catch(error){
   await db.query('ROLLBACK TO SAVEPOINT api_job_work');await db.query('RELEASE SAVEPOINT api_job_work');
   if(error instanceof AccessError||Number(row.attempts)>=3){
    await db.query("UPDATE api_operations SET status='failed',error_code=$2,updated_at=now(),lease_until=NULL,claim_token=NULL WHERE id=$1",[job,error instanceof AccessError?error.code:'operation_failed']);
   }else await db.query("UPDATE api_operations SET status='pending',updated_at=now(),lease_until=now()+interval '30 seconds',claim_token=NULL WHERE id=$1",[job]);
  }
 });
 return true;
}
// Server-internal dispatcher. Callers authenticate and authorize the
// selected key in the SAME transaction before passing the scope.
export async function dispatchRegisteredOperation(db:PoolClient,operationID:string,s:Scope,request:FastifyRequest,parameters:Record<string,string>,query:unknown,services?:DownstreamServices):Promise<Result>{
 const route=routeByID.get(operationID);
 if(!route?.register)throw new AccessError(403,'operation_unavailable');
 const d=handlers[operationID],receiptRoute=operationID==='get_v1_operations_id';
 if(!receiptRoute&&(!route.handler||!d))throw new AccessError(503,'operation_unavailable');
     const p=parameters;for(const value of Object.values(p??{}))parse(id,value);
     const mutation=route.method!=='GET'&&route.method!=='HEAD';
     const q=validQuery(query,route.operationId,mutation);
     if(receiptRoute){const result=await receipt(db,s,p.id);return {...result,body:{data:selected(publicResponseView(result.body.data),q.fields)}};}
     let upload:UploadInput|undefined;
     try{
     if(request.isMultipart?.()&&d.transport!=='multipart')throw new AccessError(422,'invalid_upload');
     if(d.transport==='multipart'&&request.isMultipart?.()){
      upload=await requireService(services,'readUpload')(request,s);
      if(!/^[a-f0-9]{64}$/.test(upload.sha256)||!Number.isSafeInteger(upload.bytes)||upload.bytes<0)throw new AccessError(422,'invalid_upload');
     }
     const fileBody=upload?{mode:'multipart',filename:upload.filename,mimeType:upload.mimeType,...(route.method==='PATCH'?{revision:upload.revision}:upload.documentID?{documentID:upload.documentID}:{})}:undefined;
     const b=parse(d.schema,fileBody??request.body??{}) as Record<string,any>,c={db,s,p:p??{},q,b,mutation,services,upload};
     const prefer=request.headers.prefer??'';if(Array.isArray(prefer))throw new AccessError(422,'invalid_prefer');const preferences=prefer.split(',').map(x=>x.trim());
     const minimal=preferences.includes('return=minimal'),asynchronous=preferences.includes('respond-async');
     if(asynchronous&&(!mutation||!d.async))throw new AccessError(422,'async_not_supported');
     const key=request.headers['idempotency-key'];if(Array.isArray(key))throw new AccessError(422,'invalid_idempotency_key');
     if(!mutation&&key)throw new AccessError(422,'invalid_idempotency_key');
     if(!mutation)return execute(c,route.operationId,false);
     // Existing resource versions/occurrences/transfer receipts identify retries.
     // A genuinely new creation remains a new intention, even with identical text.
     const requestBody={p,q,b,minimal,asynchronous,...(upload?{sha256:upload.sha256,bytes:upload.bytes}:{})};
     const version=b.revision??b.occurrenceID??b.uploadID;
     const internalKey=version===undefined?undefined:'auto:'+fingerprint(requestBody);
     const result=await idempotent(db,s.keyId,route.operationId,key??internalKey,requestBody,s.permissions,false,()=>asynchronous?enqueue(c,route.operationId,minimal):internalKey?execute(c,route.operationId,minimal):executeTracked(c,route.operationId,minimal));
     if(b.mode==='signed'&&result.body?.data?.uploadID){
      return {...result,body:{data:await requireService(services,'signAttachmentUpload')(db,s,result.body.data.uploadID)}};
     }
     return result.binary?result:{...result,body:publicResponseView(result.body)};
     }finally{if(upload)await upload.dispose();}

}
export function sendOperationResult(reply:FastifyReply,operationID:string,result:Result){
    if(operationID.includes('_attachments')){reply.header('Cache-Control','private, no-store');reply.header('X-Content-Type-Options','nosniff');}
    if(result.binary){const b=result.binary;reply.type(b.contentType);if(b.byteCount!==undefined)reply.header('Content-Length',String(b.byteCount));if(b.filename)reply.header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(b.filename));return reply.code(result.status).send(b.stream);}
    if(result.status===202){reply.header('Location','/v1/operations/'+result.body.data.operationID);reply.header('Preference-Applied','respond-async');}
    return reply.code(result.status).send(result.body);
}
export function registerRoutes(app:FastifyInstance,services?:DownstreamServices,runTransaction:typeof transaction=transaction,connectionScoped=false){
 const admissions=new WeakMap<FastifyRequest,Awaited<ReturnType<typeof admitRequest>>>();
 for(const route of routes){
  if(!route.register)continue;
  const d=handlers[route.operationId],receiptRoute=route.operationId==='get_v1_operations_id';
  if(!receiptRoute&&(!route.handler||!d))throw new Error('Missing registered handler: '+route.operationId);
  app.route({method:route.method,url:connectionScoped?"/connections/:connectID"+route.url:route.url,
   onRequest:async(request,reply)=>{
    const admission=await runTransaction(db=>admitRequest(db,request.headers.authorization,connectionScoped?(request.params as Record<string,string>).connectID:undefined));admissions.set(request,admission);
    if(!admission.allowed){reply.header('Retry-After',String(admission.retryAfter));throw new AccessError(429,'rate_limit_exceeded');}
   },
   onResponse:async(request,reply)=>{
    const admission=admissions.get(request);if(!admission)return;admissions.delete(request);
    try{await finishRequest(admission,reply.statusCode<400,runTransaction);}catch{request.log.warn('Usage aggregate update failed');}
   },
   handler:async(request,reply)=>{
    const result=await runTransaction(async db=>{
     const s=await authorize(db,request.headers.authorization,route.operationId);
     const {connectID,...parameters}=request.params as Record<string,string>;
     if(connectionScoped&&s.connectionId!==connectID)throw new AccessError(401,"invalid_key");
     return dispatchRegisteredOperation(db,route.operationId,s,request,parameters,request.query,services);
    });
    return sendOperationResult(reply,route.operationId,result);
   }});
 }
}
