import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import type {AccountScope} from './account-service.js';
import type {ResourceScope} from './resource-scope.js';
import {fingerprint} from './api/behavior.js';
import {requireService,type DownstreamServices,type UploadInput} from './api/downstream.js';
import {attachmentRow} from './attachment-service.js';
import {attachmentRevision} from './attachment-policy.js';
import {nativeEditClock,setEditClock,archiveIntent} from './conflict-service.js';
import {chooseConflictOutcome} from './conflict-policy.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function assertTransferAllowed(db:PoolClient,s:AccountScope){
 const row=(await db.query('SELECT paused FROM sync_device_state WHERE library_id=$1 AND device_id=$2',[s.libraryID,s.deviceID])).rows[0];
 if(row?.paused)throw new AccessError(409,'sync_paused');
}
async function begin(db:PoolClient,s:AccountScope,id:string,direction:'upload'|'download',digest:string){
 if(!uuid.test(id))throw new AccessError(422,'invalid_transfer_id');
 await assertTransferAllowed(db,s);
 const r=(await db.query('SELECT * FROM sync_asset_transfers WHERE library_id=$1 AND device_id=$2 AND id=$3 FOR UPDATE',[s.libraryID,s.deviceID,id])).rows[0];
 if(r){
  if(r.direction!==direction||r.request_digest!==digest)throw new AccessError(409,'transfer_id_reused');
  if(r.status==='completed')return r;
  await db.query("UPDATE sync_asset_transfers SET attempts=attempts+1,status='pending',last_error=NULL,updated_at=now() WHERE library_id=$1 AND device_id=$2 AND id=$3",[s.libraryID,s.deviceID,id]);
 }else await db.query('INSERT INTO sync_asset_transfers(library_id,device_id,id,direction,request_digest,status) VALUES($1,$2,$3,$4,$5,\'pending\')',[s.libraryID,s.deviceID,id,direction,digest]);
 return null;
}
async function finish(db:PoolClient,s:AccountScope,id:string,status:'pending'|'failed'|'completed',result:unknown,error?:string){
 await db.query('UPDATE sync_asset_transfers SET status=$4,result=$5::jsonb,last_error=$6,updated_at=now() WHERE library_id=$1 AND device_id=$2 AND id=$3',[s.libraryID,s.deviceID,id,status,JSON.stringify(result),error??null]);
}
export async function uploadNativeAsset(db:PoolClient,s:AccountScope,scope:ResourceScope,services:DownstreamServices,id:string,identity:{id:string;relativePath:string},input:UploadInput&{documentID:string},replacementBase:string|undefined,changedAt:string){
 if(!uuid.test(identity.id))throw new AccessError(422,'invalid_attachment_identity');
 const hash=fingerprint({spaceID:scope.spaceID,documentID:input.documentID,filename:input.filename,mime:input.mimeType??null,sha256:input.sha256,bytes:input.bytes,identity,replacementBase:replacementBase??null,changedAt});
 const old=await begin(db,s,id,'upload',hash);if(old)return {status:200,data:old.result};
 const clock=await nativeEditClock(db,s,id,changedAt);
 await db.query('SAVEPOINT sync_transfer_upload');
 try{
  let result:Record<string,unknown>;
  if(replacementBase!==undefined){
   const base=(await db.query('SELECT revision::text,deleted,payload,changed_at FROM sync_records WHERE library_id=$1 AND resource=$2 AND record_key=jsonb_build_object(\'id\',$3::text) AND space_id=$4',[s.libraryID,'attachments',identity.id,scope.spaceID])).rows[0];
   const intent={type:'attachment_replacement',attachmentID:identity.id,documentID:input.documentID,relativePath:identity.relativePath,filename:input.filename,sha256:input.sha256,bytes:input.bytes,expected:replacementBase};
   if(!base)throw new AccessError(404,'attachment_not_found');
   if(!base.deleted&&base.payload?.documentID!==input.documentID)throw new AccessError(409,'attachment_document_mismatch');
   const stale=base.revision!==replacementBase;
   const hidden=base.deleted||base.payload?.deletedAt!=null;
   const winner=chooseConflictOutcome({incoming:clock.changedAt,current:new Date(base.changed_at).toISOString(),stale,deleted:!!base.deleted});
   if(winner==='current'||hidden){
    // Even the losing bytes must be durable before the device may clear this transfer.
    const archived=await requireService(services,'archiveNativeAsset')(db,scope,input);
    await archiveIntent(db,s,'transfer:'+id,clock,{...intent,archivedPath:archived.path},base,hidden?'deleted_attachment':'newer_committed_attachment');
    result={id:identity.id,status:'superseded',resolution:'automatic',refreshFromCloud:true,authoritative:base.deleted?{id:identity.id,deleted:true}:base.payload};
   }else{
    const old=await attachmentRow(db,scope,identity.id,false,true);
    if(old.documentID!==input.documentID)throw new AccessError(409,'attachment_document_mismatch');
    if(stale)await archiveIntent(db,s,'transfer:'+id,clock,intent,base,'newer_incoming_attachment');
    await setEditClock(db,clock,stale);
    result=await requireService(services,'updateAttachment')(db,scope,identity.id,attachmentRevision(old),{file:input,nativeRelativePath:identity.relativePath});
   }
  }else{
   await setEditClock(db,clock);
   result=await requireService(services,'uploadAttachment')(db,scope,input,identity);
  }
  await setEditClock(db,null);
  await finish(db,s,id,'completed',result);
  await db.query('RELEASE SAVEPOINT sync_transfer_upload');return {status:result.status==='superseded'?200:201,data:result};
 }catch(error){
  await db.query('ROLLBACK TO SAVEPOINT sync_transfer_upload');await db.query('RELEASE SAVEPOINT sync_transfer_upload');
  const code=error instanceof AccessError?error.code:'attachment_transfer_failed';
  await finish(db,s,id,'failed',null,code);return {status:error instanceof AccessError?error.status:503,error:code};
 }
}
export async function nativeAssetManifest(db:PoolClient,s:AccountScope,after:string,limit:number){
 await assertTransferAllowed(db,s);
 const rows=(await db.query("SELECT relative_path AS path,sha256,byte_count::text AS bytes,content_type AS \"contentType\" FROM storage_objects o WHERE library_id=$1 AND state='ready' AND relative_path>$2 ORDER BY relative_path LIMIT $3",[s.libraryID,after,limit+1])).rows;
 const data=rows.slice(0,limit);return {data,nextAfter:data.at(-1)?.path??after,hasMore:rows.length>limit};
}
export async function downloadNativeAsset(db:PoolClient,s:AccountScope,services:DownstreamServices,transferID:string,path:string,expectedSha256:string){
 const hash=fingerprint({path,expectedSha256});await begin(db,s,transferID,'download',hash);
 const row=(await db.query("SELECT sha256,byte_count::text AS bytes FROM storage_objects WHERE library_id=$1 AND relative_path=$2 AND state='ready'",[s.libraryID,path])).rows[0];
 if(!row||row.sha256!==expectedSha256){await finish(db,s,transferID,'failed',null,'asset_changed_or_missing');return {status:409,error:'asset_changed_or_missing'} as const;}
 try{
  const result=await requireService(services,'readNativeAsset')(db,s,path);
  if(result.sha256!==expectedSha256){result.stream.destroy();throw new AccessError(409,'asset_changed_or_missing');}
  // Delivery is pending until the device independently verifies the checksum and acknowledges local persistence.
  await finish(db,s,transferID,'pending',{path,sha256:row.sha256,bytes:row.bytes});
  return {status:200,binary:result} as const;
 }catch(error){const code=error instanceof AccessError?error.code:'attachment_transfer_failed';await finish(db,s,transferID,'failed',null,code);return {status:error instanceof AccessError?error.status:503,error:code} as const;}
}
export async function acknowledgeNativeAsset(db:PoolClient,s:AccountScope,id:string,sha256:string){
 const r=(await db.query("SELECT * FROM sync_asset_transfers WHERE library_id=$1 AND device_id=$2 AND id=$3 AND direction='download' FOR UPDATE",[s.libraryID,s.deviceID,id])).rows[0];
 if(!r||!r.result||r.result.sha256!==sha256||r.status==='failed')throw new AccessError(409,'asset_acknowledgment_invalid');
 await finish(db,s,id,'completed',r.result);return {id,status:'completed'};
}
