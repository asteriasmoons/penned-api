import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {PoolClient} from 'pg';
import websocket from '@fastify/websocket';
import {z} from 'zod';
import {transaction,pool} from './database.js';
import {requireAccount,type AccountScope} from './account-service.js';
import {AccessError} from './auth/authorization.js';
import {beginSnapshot,snapshotPage,acknowledgeSnapshot,nativePull,acknowledge,nativePush,syncStatus,setSyncPreferences,lockLibrary} from './sync-service.js';
import {parse} from './api/behavior.js';
import {requireService,type DownstreamServices} from './api/downstream.js';
import {documentRow} from './resource-scope.js';
import {readMultipart} from './attachment-input.js';
import {rebindDevice} from './device-rebind.js';
import {uploadNativeAsset,nativeAssetManifest,downloadNativeAsset,acknowledgeNativeAsset} from './sync-transfers.js';
const id=z.string().min(1).max(256),cursor=z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
const pageLimit=z.coerce.number().int().min(1).max(500).default(200);
const editTime=z.string().datetime({offset:true});
const mutation=z.object({id,changedAt:editTime,spaceID:id,operation:z.string().max(160),params:z.record(z.string(),id),body:z.unknown(),base:z.array(z.object({resource:id,key:z.record(z.string(),id),revision:z.union([cursor,z.string().regex(/^after:[A-Za-z0-9_-]{1,256}$/)]).nullable()}).strict()).max(100),identityPlan:z.array(id).max(10000).optional(),dependsOn:z.array(id).max(100).optional(),priority:z.enum(['opened','task','normal','asset']).optional()}).strict();
const preferences=z.object({cellularMetadata:z.boolean().optional(),wifiLargeDownloads:z.boolean().optional(),wifiLargeUploads:z.boolean().optional(),pauseMeteredTransfers:z.boolean().optional(),respectLowDataMode:z.boolean().optional()}).strict();
const diagnostics=z.object({pendingUploads:z.number().int().nonnegative().optional(),pendingDownloads:z.number().int().nonnegative().optional(),failedOperations:z.number().int().nonnegative().optional(),attachmentTransfers:z.number().int().nonnegative().optional(),status:z.enum(['idle','syncing','offline','paused','failed']).optional()}).strict();
const nativeGrants=Object.fromEntries(['documents','blocks','folders','daily_notes','tasks','templates','collections','attachments'].map(k=>[k,'read_write']));
async function assetScope(db:Parameters<typeof requireAccount>[0],s:AccountScope,spaceID:string){
 if(!(await db.query('SELECT 1 FROM spaces WHERE id=$1 AND "libraryID"=$2 AND NOT "isArchived"',[spaceID,s.libraryID])).rowCount)throw new AccessError(404,'space_not_found');
 return {spaceID,libraryID:s.libraryID,permissions:nativeGrants};
}
export async function registerSyncRoutes(app:FastifyInstance,services:DownstreamServices){
 // Native protocol has its own release gate, independent of the external route registry.
 if(process.env.NATIVE_SYNC_ENABLED!=='true')return;
 await app.register(websocket,{options:{maxPayload:1024}});
 const run=<T>(req:FastifyRequest,fn:(db:Parameters<typeof requireAccount>[0],s:AccountScope)=>Promise<T>)=>transaction(async db=>fn(db,await requireAccount(db,req.headers.authorization)));
 app.addHook('onSend',async(req,reply,payload)=>{if(req.url.startsWith('/internal/sync/'))reply.header('Cache-Control','no-store');return payload;});
 app.post('/internal/sync/snapshot',req=>run(req,beginSnapshot));
 app.get('/internal/sync/snapshot/:id',req=>{const p=parse(z.object({id}),req.params),q=parse(z.object({after:cursor.default('0'),limit:pageLimit}).strict(),req.query);return run(req,(db,s)=>snapshotPage(db,s,p.id,q.after,q.limit));});
 app.post('/internal/sync/snapshot/:id/ack',req=>{const p=parse(z.object({id}),req.params);return run(req,(db,s)=>acknowledgeSnapshot(db,s,p.id));});
 app.get('/internal/sync/changes',req=>{const q=parse(z.object({after:cursor,limit:pageLimit}).strict(),req.query);return run(req,(db,s)=>nativePull(db,s,q.after,q.limit));});
 app.post('/internal/sync/ack',req=>{const b=parse(z.object({cursor}).strict(),req.body);return run(req,(db,s)=>acknowledge(db,s,b.cursor));});
 app.post('/internal/sync/push',req=>{const b=parse(z.object({mutations:z.array(mutation).min(1).max(100),mode:z.enum(['atomic','ordered']).default('atomic')}).strict(),req.body);return run(req,(db,s)=>nativePush(db,s,b.mutations.map(m=>({...m,body:m.body})),services,b.mode));});
 app.get('/internal/sync/status',req=>run(req,syncStatus));
 app.post('/internal/sync/device/rebind',req=>{const b=parse(z.object({previousDeviceID:z.string().uuid()}).strict(),req.body);return run(req,(db,s)=>rebindDevice(db,s,b.previousDeviceID));});
 app.patch('/internal/sync/preferences',req=>{const b=parse(z.object({paused:z.boolean().optional(),preferences:preferences.optional(),diagnostics:diagnostics.optional()}).strict(),req.body);return run(req,(db,s)=>setSyncPreferences(db,s,b));});
 app.post('/internal/sync/spaces/:spaceID/documents/:documentID/attachments',async(req,reply)=>{
  const p=parse(z.object({spaceID:id,documentID:id}),req.params);
  const q=parse(z.object({transferID:z.string().uuid(),attachmentID:z.string().uuid(),relativePath:z.string().min(1).max(255),replacementBase:cursor.optional(),changedAt:editTime}).strict(),req.query);
  await run(req,async(db,s)=>{const scope=await assetScope(db,s,p.spaceID);await documentRow(db,scope,p.documentID);});
  const file=await readMultipart(req);
  let result;
  try{result=await run(req,async(db,s)=>{
   await lockLibrary(db,s.libraryID);const scope=await assetScope(db,s,p.spaceID);await documentRow(db,scope,p.documentID);
   if(file.documentID&&file.documentID!==p.documentID)throw new AccessError(422,'invalid_document_id');
   return uploadNativeAsset(db,s,scope,services,q.transferID,{id:q.attachmentID,relativePath:q.relativePath},{...file,documentID:p.documentID},q.replacementBase,q.changedAt);
  });}finally{await file.dispose();}
  return reply.code(result.status).send('error'in result?{error:{code:result.error,requestId:req.id}}:{data:result.data});
 });
 app.get('/internal/sync/assets',req=>{const q=parse(z.object({after:z.string().max(255).default(''),limit:pageLimit}).strict(),req.query);return run(req,(db,s)=>nativeAssetManifest(db,s,q.after,q.limit));});
 app.get('/internal/sync/assets/content',async(req,reply)=>{
  const q=parse(z.object({transferID:z.string().uuid(),path:z.string().min(1).max(255),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),req.query);
  const result=await run(req,(db,s)=>downloadNativeAsset(db,s,services,q.transferID,q.path,q.sha256));
  if('error'in result)return reply.code(result.status).send({error:{code:result.error,requestId:req.id}});
  const r=result.binary;reply.type(r.contentType).header('X-Content-Type-Options','nosniff').header('Penned-SHA256',r.sha256);if(r.byteCount!==undefined)reply.header('Content-Length',String(r.byteCount));return reply.send(r.stream);
 });
 app.post('/internal/sync/assets/:id/ack',req=>{const p=parse(z.object({id:z.string().uuid()}),req.params),b=parse(z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),req.body);return run(req,(db,s)=>acknowledgeNativeAsset(db,s,p.id,b.sha256));});
 app.get('/internal/sync/spaces/:spaceID/attachments/:id/:variant',async(req,reply)=>{
  const p=parse(z.object({spaceID:id,id,variant:z.enum(['content','thumbnail'])}),req.params);
  const result=await run(req,async(db,s)=>requireService(services,'downloadAttachment')(db,await assetScope(db,s,p.spaceID),p.id,p.variant,'stream'));
  if(!('stream'in result))throw new AccessError(503,'stream_unavailable');reply.type(result.contentType);reply.header('X-Content-Type-Options','nosniff');if(result.byteCount!==undefined)reply.header('Content-Length',String(result.byteCount));return reply.send(result.stream);
 });
 // Notifications are hints only. The client must pull the durable ledger and acknowledge its transaction groups.
 // One LISTEN connection per server process; periodic reauthentication closes revoked/expired sessions.
 const clients=new Map<any,{authorization:string|undefined;libraryID:string;busy:boolean;pendingHint:boolean}>();
 let listener:PoolClient|undefined,closed=false,connecting=false,reconnect:ReturnType<typeof setTimeout>|undefined;
 const notify=async(socket:any,client:{authorization:string|undefined;libraryID:string;busy:boolean;pendingHint:boolean},hint:boolean)=>{
  if(socket.readyState!==1)return;if(client.busy){client.pendingHint ||= hint;return;}client.busy=true;
  try{const s=await transaction(db=>requireAccount(db,client.authorization));if(s.libraryID!==client.libraryID){socket.close(1008);return;}if(hint)socket.send(JSON.stringify({type:'changes_available'}));}
  catch{socket.close(1008);}finally{client.busy=false;if(client.pendingHint){client.pendingHint=false;void notify(socket,client,true);}}
 };
 const hintAll=()=>{for(const [socket,c] of clients)void notify(socket,c,true);};
 const scheduleReconnect=()=>{if(!closed&&!reconnect)reconnect=setTimeout(()=>{reconnect=undefined;void connectListener();},2000);};
 async function connectListener(){
  if(closed||connecting||listener)return;connecting=true;
  let db:PoolClient|undefined;
  try{
   db=await pool.connect();if(closed){db.release();return;}
   const current=db;current.on('error',()=>{
    if(listener!==current)return;listener=undefined;current.release(true);scheduleReconnect();
   });
   current.on('notification',message=>{if(message.channel==='penned_sync')for(const [socket,c] of clients)if(c.libraryID===message.payload)void notify(socket,c,true);});
   await current.query('LISTEN penned_sync');
   if(closed){current.release();return;}
   listener=current;hintAll();
  }catch{db?.release(true);scheduleReconnect();}finally{connecting=false;}
 }
 await connectListener();
 const heartbeat=setInterval(hintAll,30000);
 app.get('/internal/sync/realtime',{websocket:true,preValidation:async req=>{await transaction(db=>requireAccount(db,req.headers.authorization));}},(socket,req)=>{
  socket.on('message',()=>{socket.close(1008);});
  socket.on('close',()=>clients.delete(socket));socket.on('error',()=>clients.delete(socket));
  void transaction(db=>requireAccount(db,req.headers.authorization)).then(s=>{
   if(socket.readyState!==1)return;
   clients.set(socket,{authorization:req.headers.authorization,libraryID:s.libraryID,busy:false,pendingHint:false});
   socket.send(JSON.stringify({type:'changes_available'}));
  }).catch(()=>socket.close(1008));
 });
 app.addHook('preClose',async()=>{closed=true;clearInterval(heartbeat);if(reconnect)clearTimeout(reconnect);for(const socket of clients.keys())socket.close(1001);const db=listener;listener=undefined;if(db){await db.query('UNLISTEN penned_sync').catch(()=>{});db.release();}});
}
