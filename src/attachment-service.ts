import {newResourceID} from './sync-identities.js';
import {randomUUID,createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {documentRow,lockSpace,requireGrant,permitted,type ResourceScope} from './resource-scope.js';
import {persistContent} from './resource-documents.js';
import {assetPaths} from './resource-clone.js';
import {walk} from './resource-content.js';
import type {NodeJSON} from './editor/blocks.js';
import type {DownstreamServices,UploadInput} from './api/downstream.js';
import type {Bucket} from './attachment-bucket.js';
import {stageStream,stageURL,readMultipart,type StagedFile} from './attachment-input.js';
import {inspectMedia,makePreview,type Media} from './attachment-preview.js';
import {maximumBytes,validateFileSize,safeFilename,newPath,attachmentRevision,referencePaths,referencesAttachment,replaceAttachmentReferences,removeAttachmentReferences,signedUploadTTL,signedDownloadTTL} from './attachment-policy.js';
type KeyScope=ResourceScope&{keyId?:string;connectionId?:string};
type Incoming=UploadInput&{documentID:string};
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const ioLock=(db:PoolClient)=>db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('attachment-io',0))");
function keyScope(s:KeyScope){if(!s.keyId||!s.connectionId)throw new AccessError(403,'integration_key_required');return {keyId:s.keyId,connectionId:s.connectionId};}
async function writableDocument(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'attachments','write');requireGrant(s,'documents','write');
 const d=await documentRow(db,s,id,false,true);if(d.isArchived)throw new AccessError(404,'document_not_found');
 if(d.templateID)requireGrant(s,'templates','write');if(d.dailyNoteDate)requireGrant(s,'daily_notes','write');return d;
}
async function remaining(db:PoolClient,s:ResourceScope,excludeSession?:string){
 const result=(await db.query('SELECT lim.attachment_bytes,coalesce((SELECT sum(byte_count) FROM attachment_physical_objects WHERE library_id=l.id),0) AS used,coalesce((SELECT sum(expected_bytes) FROM attachment_upload_sessions WHERE library_id=l.id AND completed_at IS NULL AND expires_at>now() AND ($2::text IS NULL OR id<>$2)),0) AS reserved FROM libraries l LEFT JOIN storage_allowances lim ON lim.owner_key=l."ownerKey" WHERE l.id=$1',[s.libraryID,excludeSession??null])).rows[0];
 if(!result)throw new AccessError(404,'library_not_found');
 return result.attachment_bytes===null?null:BigInt(result.attachment_bytes)-BigInt(result.used)-BigInt(result.reserved);
}
export async function attachmentRow(db:PoolClient,s:ResourceScope,id:string,includeDeleted=false,write=false){
 const row=(await db.query('SELECT a.*,coalesce(l.revision,1)::text AS "attachmentRevision",l.deleted_at,l.recovery_until,l.preview_status,l.media_json,d."templateID",d."dailyNoteDate" FROM attachments a JOIN documents d ON d.id=a."documentID" JOIN spaces sp ON sp.id=d."spaceID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE a.id=$1 AND d."spaceID"=$2 AND sp."libraryID"=$3 AND NOT sp."isArchived" AND NOT d."isTrashed" AND NOT d."isArchived" AND ($4 OR l.deleted_at IS NULL)',[id,s.spaceID,s.libraryID,includeDeleted])).rows[0];
 if(!row)throw new AccessError(404,'attachment_not_found');
 const action=write?'write':'read';requireGrant(s,'attachments',action);requireGrant(s,'documents',action);
 if(row.templateID)requireGrant(s,'templates',action);if(row.dailyNoteDate)requireGrant(s,'daily_notes',action);return row;
}
export function publicAttachment(row:any){
 const mime=String(row.mimeType??'application/octet-stream'),media:Media=row.media_json??{kind:mime==='application/pdf'?'pdf':mime.startsWith('image/')?'image':mime.startsWith('video/')?'video':mime.startsWith('audio/')?'audio':'file',mimeType:mime,uti:row.uti??null};
 return {id:row.id,documentID:row.documentID,originalFileName:row.originalFileName,mimeType:row.mimeType,uti:row.uti,fileSize:Number(row.fileSize),createdAt:row.createdAt,revision:attachmentRevision(row),previewStatus:row.preview_status??'pending',...(row.deleted_at?{deletedAt:row.deleted_at}:{file:editorFile(row,media)})};
}
export async function listAttachments(db:PoolClient,s:ResourceScope,documentID?:string,includeDeleted=false){
 requireGrant(s,'attachments','read');requireGrant(s,'documents','read');
 if(documentID)await documentRow(db,s,documentID);
 const rows=(await db.query('SELECT a.*,coalesce(l.revision,1)::text AS "attachmentRevision",l.deleted_at,l.recovery_until,l.preview_status,l.media_json,d."templateID",d."dailyNoteDate" FROM attachments a JOIN documents d ON d.id=a."documentID" JOIN spaces sp ON sp.id=d."spaceID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE d."spaceID"=$1 AND sp."libraryID"=$2 AND NOT sp."isArchived" AND NOT d."isTrashed" AND NOT d."isArchived" AND ($3::text IS NULL OR d.id=$3) AND ($4 OR l.deleted_at IS NULL) ORDER BY a.id',[s.spaceID,s.libraryID,documentID??null,includeDeleted])).rows;
 return rows.filter(r=>(!r.templateID||permitted(s,'templates','read'))&&(!r.dailyNoteDate||permitted(s,'daily_notes','read'))).map(publicAttachment);
}
async function alias(db:PoolClient,s:ResourceScope,documentID:string,physical:any,filename:string,mime:string,requestedPath?:string){
 const path=requestedPath??newPath(filename);
 if(requestedPath&&(path==='.'||path==='..'||path.length>255||path.includes('/')||path.includes('\\')||/[\x00-\x1f\x7f]/.test(path)))throw new AccessError(422,'invalid_attachment_path');
 if(requestedPath&&(await db.query('SELECT 1 FROM storage_objects WHERE library_id=$1 AND relative_path=$2',[s.libraryID,path])).rowCount)throw new AccessError(409,'attachment_path_already_used');
 await db.query("INSERT INTO storage_objects(library_id,object_key,relative_path,byte_count,sha256,content_type,state) VALUES($1,$2,$3,$4,$5,$6,'ready')",[s.libraryID,physical.object_key,path,physical.byte_count,physical.sha256,mime]);
 await db.query('INSERT INTO attachment_asset_owners(library_id,relative_path,space_id,document_id) VALUES($1,$2,$3,$4)',[s.libraryID,path,s.spaceID,documentID]);return path;
}
async function existingObject(db:PoolClient,s:ResourceScope,path:string){
 const row=(await db.query("SELECT p.*,a.content_type FROM storage_objects a JOIN attachment_physical_objects p ON p.object_key=a.object_key AND p.library_id=a.library_id WHERE a.library_id=$1 AND a.relative_path=$2 AND a.state='ready'",[s.libraryID,path])).rows[0];
 if(!row)throw new AccessError(409,'attachment_object_missing');return row;
}
async function storeFile(db:PoolClient,s:ResourceScope,bucket:Bucket,file:StagedFile,documentID:string,mime:string,excludeSession?:string,requestedPath?:string){
 await ioLock(db);
 let row=(await db.query('SELECT * FROM attachment_physical_objects WHERE library_id=$1 AND sha256=$2',[s.libraryID,file.sha256])).rows[0];
 if(row&&BigInt(row.byte_count)!==BigInt(file.bytes))throw new AccessError(409,'attachment_integrity_mismatch');
 if(!row){
  validateFileSize(file.bytes,maximumBytes(),await remaining(db,s,excludeSession));
  const key='objects/'+digest(s.libraryID)+'/'+randomUUID();
  await bucket.put(key,file.source,file.bytes);
  row=(await db.query('INSERT INTO attachment_physical_objects(object_key,library_id,sha256,byte_count) VALUES($1,$2,$3,$4) RETURNING *',[key,s.libraryID,file.sha256,file.bytes])).rows[0];
 }
 return alias(db,s,documentID,row,file.filename,mime,requestedPath);
}
async function retain(db:PoolClient,s:ResourceScope,path:string){
 await db.query("INSERT INTO attachment_retained_paths(library_id,relative_path,retain_until) VALUES($1,$2,now()+interval '30 days') ON CONFLICT(library_id,relative_path) DO UPDATE SET retain_until=greatest(attachment_retained_paths.retain_until,excluded.retain_until)",[s.libraryID,path]);
}
function assertAttachmentRevision(row:any,revision:string){if(attachmentRevision(row)!==revision)throw new AccessError(412,'stale_revision');}
async function referringDocuments(db:PoolClient,s:ResourceScope,row:any){
 // Include trashed documents so recoverable content cannot silently lose references.
 const docs=(await db.query('SELECT d.* FROM documents d JOIN spaces sp ON sp.id=d."spaceID" WHERE sp."libraryID"=$1 AND (d."tipTapJSON"::text LIKE $2 OR d."tipTapJSON"::text LIKE $3 OR d.id=$4 OR ($5::text IS NOT NULL AND d."tipTapJSON"::text LIKE $5)) ORDER BY d.id',[s.libraryID,'%'+row.id+'%','%'+row.relativePath+'%',row.documentID,row.thumbnailRelativePath?'%'+row.thumbnailRelativePath+'%':null])).rows;
 return docs.filter(d=>{let found=false;walk(d.tipTapJSON,n=>{if(referencesAttachment(n,row))found=true;});return found;});
}
function editorFile(row:any,media:Media){
 return {attachmentID:row.id,relativePath:row.relativePath,name:row.originalFileName,mimeType:media.mimeType,kind:media.kind,size:Number(row.fileSize),typeLabel:media.kind==='pdf'?'PDF':row.originalFileName.split('.').at(-1)?.toUpperCase().slice(0,8)??'FILE',...(media.width?{width:media.width}:{}),...(media.height?{height:media.height}:{}),...(row.thumbnailRelativePath?{previewPath:row.thumbnailRelativePath}:{})};
}
async function authorizeReferenceWrites(db:PoolClient,s:ResourceScope,docs:any[]){
 if(docs.length)requireGrant(s,'blocks','write');
 for(const d of docs){if(d.spaceID!==s.spaceID||d.isTrashed||d.isArchived)throw new AccessError(409,'attachment_reference_outside_mutable_scope');await writableDocument(db,s,d.id);}
}
async function importFile(db:PoolClient,s:ResourceScope,bucket:Bucket,input:Incoming,replace?:{id:string;revision:string},excludeSession?:string,nativeIdentity?:{id:string;relativePath:string}){
 await lockSpace(db,s);await writableDocument(db,s,input.documentID);
 validateFileSize(input.bytes,maximumBytes(),await remaining(db,s,excludeSession));
 const file=input as StagedFile,media=await inspectMedia(file);
 let old:any,docs:any[]=[];
 if(replace){old=await attachmentRow(db,s,replace.id,false,true);assertAttachmentRevision(old,replace.revision);if(old.documentID!==input.documentID)throw new AccessError(409,'attachment_document_mismatch');docs=await referringDocuments(db,s,old);await authorizeReferenceWrites(db,s,docs);}
 if(nativeIdentity&&!replace&&(await db.query('SELECT 1 FROM attachments WHERE id=$1 UNION ALL SELECT 1 FROM sync_records WHERE library_id=$2 AND resource=\'attachments\' AND record_key=jsonb_build_object(\'id\',$1::text) LIMIT 1',[nativeIdentity.id,s.libraryID])).rowCount)throw new AccessError(409,'attachment_identity_already_used');
 const path=await storeFile(db,s,bucket,file,input.documentID,media.mimeType,excludeSession,nativeIdentity?.relativePath);
 let thumb:string|null=null;
 const preview=await makePreview(file,media);let previewStatus=preview.status;
 if(preview.file){
  try{const free=await remaining(db,s,excludeSession);if(free!==null&&BigInt(preview.file.bytes)>free)previewStatus='failed';else thumb=await storeFile(db,s,bucket,preview.file,input.documentID,'image/png',excludeSession);}
  finally{await preview.file.dispose();}
 }
 const attachmentID=old?.id??nativeIdentity?.id??randomUUID(),filename=safeFilename(input.filename);
 if(old){
  for(const p of referencePaths(old))await retain(db,s,p);
  await db.query('UPDATE attachments SET "originalFileName"=$2,"storedFileName"=$3,"relativePath"=$3,"mimeType"=$4,uti=$5,"fileSize"=$6,"thumbnailRelativePath"=$7 WHERE id=$1',[attachmentID,filename,path,media.mimeType,media.uti,input.bytes,thumb]);
  await db.query('INSERT INTO attachment_lifecycle(attachment_id,revision,preview_status,media_json) VALUES($1,2,$2,$3::jsonb) ON CONFLICT(attachment_id) DO UPDATE SET revision=attachment_lifecycle.revision+1,preview_status=excluded.preview_status,media_json=excluded.media_json',[attachmentID,previewStatus,JSON.stringify(media)]);
 }else{
  await db.query('INSERT INTO attachments(id,"documentID","originalFileName","storedFileName","relativePath","mimeType",uti,"fileSize","thumbnailRelativePath","createdAt") VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,now())',[attachmentID,input.documentID,filename,path,media.mimeType,media.uti,input.bytes,thumb]);
  await db.query('INSERT INTO attachment_lifecycle(attachment_id,preview_status,media_json) VALUES($1,$2,$3::jsonb)',[attachmentID,previewStatus,JSON.stringify(media)]);
 }
 const current=await attachmentRow(db,s,attachmentID,false,true);
 if(old){for(const d of docs)await persistContent(db,s,d,replaceAttachmentReferences(d.tipTapJSON,old,editorFile(current,media)));}
 return publicAttachment(current);
}
export function attachmentServices(bucket:Bucket):DownstreamServices{
 const copyAssets:NonNullable<DownstreamServices['copyAssets']>=async(db,s,sourceID,targetID,paths,kind='document')=>{
  await lockSpace(db,s);await documentRow(db,s,targetID);const map=new Map<string,string>();
  const source=kind==='document'?(await db.query('SELECT * FROM documents WHERE id=$1 AND "spaceID"=$2',[sourceID,s.spaceID])).rows[0]:undefined;
  let rows:any[]=[];
  if(source){
   requireGrant(s,'attachments','write');
   rows=(await db.query('SELECT a.*,l.preview_status,l.media_json FROM attachments a JOIN documents d ON d.id=a."documentID" JOIN spaces sp ON sp.id=d."spaceID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE d."spaceID"=$1 AND sp."libraryID"=$2 AND l.deleted_at IS NULL AND (d.id=$3 OR a."relativePath"=ANY($4::text[]))',[s.spaceID,s.libraryID,sourceID,[...paths]])).rows;
   const allowed=assetPaths(source.tipTapJSON);for(const p of [source.cover,source.appearanceJSON?.editorBackground?.imagePath,source.appearanceJSON?.innerPageBackground?.imagePath,source.cardStyleJSON?.background?.imagePath])if(typeof p==='string'&&p)allowed.add(p);
   for(const p of paths)if(!allowed.has(p))throw new AccessError(403,'invalid_asset_source');
  }else if(kind==='template'){
   requireGrant(s,'templates','read');requireGrant(s,'attachments','write');
   const template=(await db.query('SELECT "tipTapJSON" FROM templates WHERE id=$1 AND "spaceID"=$2',[sourceID,s.spaceID])).rows[0];
   if(!template)throw new AccessError(404,'template_not_found');
   const allowed=assetPaths(template.tipTapJSON);
   for(const p of paths)if(!allowed.has(p))throw new AccessError(403,'invalid_template_asset');
   rows=(await db.query('SELECT a.*,l.preview_status,l.media_json FROM attachments a JOIN documents d ON d.id=a."documentID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND l.deleted_at IS NULL AND a."relativePath"=ANY($2::text[])',[s.spaceID,[...paths]])).rows;
  }else{
   if(kind!=='style')throw new AccessError(404,'document_not_found');
   requireGrant(s,'styles','read');requireGrant(s,'documents','write');
   const style=(await db.query('SELECT "styleJSON" FROM "documentStyles" WHERE id=$1 AND "libraryID"=$2',[sourceID,s.libraryID])).rows[0];
   if(!style)throw new AccessError(404,'style_not_found');
   const d=style.styleJSON,allowed=new Set([d.cover,d.appearance?.editorBackground?.imagePath,d.appearance?.innerPageBackground?.imagePath]);
   for(const p of paths)if(!allowed.has(p))throw new AccessError(403,'invalid_style_asset');
  }
  async function copyPath(path:string,filename:string){
   if(map.has(path))return map.get(path)!;
   if(kind!=='style'){
    const owned=await db.query('SELECT 1 FROM attachment_asset_owners WHERE library_id=$1 AND relative_path=$2 AND space_id=$3',[s.libraryID,path,s.spaceID]);if(!owned.rowCount)throw new AccessError(403,'invalid_asset_source');
   }
   const obj=await existingObject(db,s,path);const next=await alias(db,s,targetID,obj,filename,obj.content_type??'application/octet-stream');map.set(path,next);return next;}
  for(const row of rows){
   const id=newResourceID(),path=await copyPath(row.relativePath,row.originalFileName),thumbnail=row.thumbnailRelativePath?await copyPath(row.thumbnailRelativePath,'Preview.png'):null;
   await db.query('INSERT INTO attachments(id,"documentID","originalFileName","storedFileName","relativePath","mimeType",uti,"fileSize","thumbnailRelativePath","createdAt") VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,now())',[id,targetID,row.originalFileName,path,row.mimeType,row.uti,row.fileSize,thumbnail]);
   await db.query('INSERT INTO attachment_lifecycle(attachment_id,preview_status,media_json) VALUES($1,$2,$3::jsonb)',[id,row.preview_status??'pending',row.media_json?JSON.stringify(row.media_json):null]);map.set(row.id,id);
  }
  for(const path of paths)await copyPath(path,path);
  return map;
 };
 return {
  copyAssets,
  readUpload:async(request)=>readMultipart(request),
  uploadAttachment:async(db,s,input,nativeIdentity)=>importFile(db,s,bucket,input,undefined,undefined,nativeIdentity),
  archiveNativeAsset:async(db,s,input)=>{
   await lockSpace(db,s);await writableDocument(db,s,input.documentID);
   const file=input as StagedFile,media=await inspectMedia(file);
   const path=await storeFile(db,s,bucket,file,input.documentID,media.mimeType);
   await db.query('INSERT INTO sync_conflict_assets(library_id,relative_path) VALUES($1,$2) ON CONFLICT DO NOTHING',[s.libraryID,path]);
   return {path,sha256:input.sha256,bytes:input.bytes};
  },
  readNativeAsset:async(db,s,path)=>{
   const r=(await db.query("SELECT object_key,sha256,byte_count FROM storage_objects WHERE library_id=$1 AND relative_path=$2 AND state='ready'",[s.libraryID,path])).rows[0];
   if(!r)throw new AccessError(404,'asset_not_found');return {stream:await bucket.get(r.object_key),contentType:'application/octet-stream',byteCount:Number(r.byte_count),sha256:r.sha256};
  },
  importAttachmentURL:async(db,s,input)=>{
   await lockSpace(db,s);await writableDocument(db,s,input.documentID);
   const free=await remaining(db,s),limit=free===null?maximumBytes():Number(free>BigInt(maximumBytes())?BigInt(maximumBytes()):free<0n?0n:free);
   const file=await stageURL(input.url,input.filename,limit);
   try{return await importFile(db,s,bucket,{...file,documentID:input.documentID},input.replace);}finally{await file.dispose();}
  },
  beginAttachmentUpload:async(db,s:KeyScope,input)=>{
   await lockSpace(db,s);await writableDocument(db,s,input.documentID);const key=keyScope(s);
   validateFileSize(input.bytes,maximumBytes(),await remaining(db,s));
   if(!/^[a-f0-9]{64}$/.test(input.sha256))throw new AccessError(422,'invalid_sha256');
   if(input.replace){const old=await attachmentRow(db,s,input.replace.id,false,true);assertAttachmentRevision(old,input.replace.revision);if(old.documentID!==input.documentID)throw new AccessError(409,'attachment_document_mismatch');}
   await ioLock(db);const uploadID=randomUUID(),staging='staging/'+digest(s.libraryID)+'/'+uploadID,filename=safeFilename(input.filename);
   const expiresAt=new Date(Date.now()+signedUploadTTL*1000);
   await db.query('INSERT INTO attachment_upload_sessions(id,library_id,space_id,document_id,key_id,connection_id,staging_key,filename,mime_type,expected_bytes,expected_sha256,replacement_id,expected_revision,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',[uploadID,s.libraryID,s.spaceID,input.documentID,key.keyId,key.connectionId,staging,filename,input.mimeType??null,input.bytes,input.sha256,input.replace?.id??null,input.replace?.revision??null,expiresAt]);
   return {uploadID,expiresAt:expiresAt.toISOString()};
  },
  signAttachmentUpload:async(db,s:KeyScope,uploadID)=>{
   const key=keyScope(s),r=(await db.query("SELECT * FROM attachment_upload_sessions WHERE id=$1 AND library_id=$2 AND space_id=$3 AND key_id=$4 AND connection_id=$5 AND completed_at IS NULL AND expires_at>now()",[uploadID,s.libraryID,s.spaceID,key.keyId,key.connectionId])).rows[0];
   if(!r)throw new AccessError(409,'upload_expired_or_completed');
   await writableDocument(db,s,r.document_id);const ttl=Math.floor((new Date(r.expires_at).getTime()-Date.now())/1000);if(ttl<1)throw new AccessError(409,'upload_expired');
   return {uploadID,url:await bucket.signedPut(r.staging_key,Number(r.expected_bytes),ttl),expiresAt:new Date(r.expires_at).toISOString(),method:'PUT',headers:{'Content-Type':'application/octet-stream','Content-Length':String(r.expected_bytes)}};
  },
  completeAttachmentUpload:async(db,s:KeyScope,uploadID,expectedDocumentID,expectedReplacementID)=>{
   await lockSpace(db,s);const key=keyScope(s);
   const session=(await db.query('SELECT * FROM attachment_upload_sessions WHERE id=$1 AND library_id=$2 AND space_id=$3 AND key_id=$4 AND connection_id=$5 FOR UPDATE',[uploadID,s.libraryID,s.spaceID,key.keyId,key.connectionId])).rows[0];
   if(!session||expectedDocumentID&&session.document_id!==expectedDocumentID||expectedReplacementID&&session.replacement_id!==expectedReplacementID||!expectedReplacementID&&session.replacement_id)throw new AccessError(404,'upload_not_found');
   if(session.completed_at){const row=await attachmentRow(db,s,session.result_id,false,true);return publicAttachment(row);}
   if(new Date(session.expires_at).getTime()<=Date.now())throw new AccessError(409,'upload_expired');
   const stream=await bucket.get(session.staging_key);
   const file=await stageStream(stream,session.filename,session.mime_type,session.document_id,Number(session.expected_bytes));
   try{
    if(file.sha256!==session.expected_sha256||BigInt(file.bytes)!==BigInt(session.expected_bytes))throw new AccessError(422,'upload_checksum_mismatch');
    const result=await importFile(db,s,bucket,{...file,documentID:session.document_id},session.replacement_id?{id:session.replacement_id,revision:session.expected_revision}:undefined,session.id);
    await db.query('UPDATE attachment_upload_sessions SET completed_at=now(),result_id=$2 WHERE id=$1',[session.id,result.id]);
    return result;
   }finally{await file.dispose();}
  },
  updateAttachment:async(db,s,id,revision,input)=>{
   await lockSpace(db,s);const row=await attachmentRow(db,s,id,!!input.restore,true);assertAttachmentRevision(row,revision);
   if(input.restore){
    if(!row.deleted_at&&!input.restoreReferences)return publicAttachment(row);
    if(row.deleted_at&&new Date(row.deleted_at).getTime()+30*86400000<=Date.now())throw new AccessError(409,'attachment_recovery_expired');
    const recovery=(await db.query('SELECT saved_references FROM attachment_lifecycle WHERE attachment_id=$1',[id])).rows[0]?.saved_references??[];
    const restoreRows=[];
    if(input.restoreReferences&&recovery.length){
     if(!row.recovery_until||new Date(row.recovery_until).getTime()<=Date.now())throw new AccessError(409,'attachment_recovery_expired');
     requireGrant(s,'blocks','write');
     for(const item of recovery){
      const d=await writableDocument(db,s,item.documentID);
      if(String(d.revision)!==String(item.revision))throw new AccessError(409,'attachment_reference_recovery_conflict');
      restoreRows.push({d,body:item.body});
     }
    }
    await db.query('UPDATE attachment_lifecycle SET deleted_at=NULL,revision=revision+1 WHERE attachment_id=$1',[id]);
    for(const item of restoreRows)await persistContent(db,s,item.d,item.body);
    if(input.restoreReferences)await db.query("UPDATE attachment_lifecycle SET saved_references='[]'::jsonb WHERE attachment_id=$1",[id]);
    return publicAttachment(await attachmentRow(db,s,id,false,true));
   }
   if(input.file)return importFile(db,s,bucket,{...input.file,documentID:row.documentID},{id,revision},undefined,input.nativeRelativePath?{id,relativePath:input.nativeRelativePath}:undefined);
   if(input.filename!==undefined){
    const docs=await referringDocuments(db,s,row);await authorizeReferenceWrites(db,s,docs);
    const name=safeFilename(input.filename);
    await db.query('UPDATE attachments SET "originalFileName"=$2 WHERE id=$1',[id,name]);
    await db.query('INSERT INTO attachment_lifecycle(attachment_id,revision) VALUES($1,2) ON CONFLICT(attachment_id) DO UPDATE SET revision=attachment_lifecycle.revision+1',[id]);
    for(const d of docs){
     const next=structuredClone(d.tipTapJSON) as NodeJSON;walk(next,n=>{if(referencesAttachment(n,row)){const a=n.attrs??{};if(n.type==='attachment')a.file={...(a.file as object),name};else if(n.type==='plainCallout')a.clipSource={...(a.clipSource as object),file:{...(a.clipSource as any)?.file,name}};}});
     await persistContent(db,s,d,next);
    }
   }
   return publicAttachment(await attachmentRow(db,s,id,false,true));
  },
  deleteAttachment:async(db,s,id,revision,input)=>{
   await lockSpace(db,s);const row=await attachmentRow(db,s,id,false,true);assertAttachmentRevision(row,revision);
   const docs=await referringDocuments(db,s,row);if(docs.length&&!input?.cascade)throw new AccessError(409,'attachment_referenced');
   await authorizeReferenceWrites(db,s,docs);
   const saved=[];for(const d of docs){const next=removeAttachmentReferences(d.tipTapJSON,row);const result=await persistContent(db,s,d,next.root);saved.push({documentID:d.id,revision:result.revision,references:next.saved,body:d.tipTapJSON});}
   for(const p of referencePaths(row))await retain(db,s,p);
   await db.query(`INSERT INTO attachment_lifecycle(attachment_id,revision,deleted_at,recovery_until,saved_references) VALUES($1,2,now(),now()+interval '30 days',$2::jsonb) ON CONFLICT(attachment_id) DO UPDATE SET revision=attachment_lifecycle.revision+1,deleted_at=now(),recovery_until=excluded.recovery_until,saved_references=excluded.saved_references`,[id,JSON.stringify(saved)]);
   const next=await attachmentRow(db,s,id,true,true);return {id,deleted:true,revision:attachmentRevision(next)};
  },
  downloadAttachment:async(db,s,id,variant,delivery)=>{
   const row=await attachmentRow(db,s,id);const path=variant==='thumbnail'?row.thumbnailRelativePath:row.relativePath;
   if(!path)throw new AccessError(404,'thumbnail_not_found');const obj=await existingObject(db,s,path);
   const filename=variant==='thumbnail'?'Preview.png':row.originalFileName;
   if(delivery==='signed')return {url:await bucket.signedGet(obj.object_key,filename),expiresIn:signedDownloadTTL,filename};
   return {stream:await bucket.get(obj.object_key),contentType:'application/octet-stream',byteCount:Number(obj.byte_count),filename};
  }
 };
}
