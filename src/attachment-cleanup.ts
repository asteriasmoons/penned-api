import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import type {Bucket} from './attachment-bucket.js';
import type {ResourceScope} from './resource-scope.js';
import {referencePaths} from './attachment-policy.js';
type Transaction=<T>(work:(db:PoolClient)=>Promise<T>)=>Promise<T>;
// Stage 7 must supply the transactional tombstone writer before expired attachment records can be purged.
export type AttachmentTombstone=(db:PoolClient,scope:ResourceScope,attachmentID:string,revision:string)=>Promise<void>;
async function isPathReferenced(db:PoolClient,libraryID:string,path:string){
 const r=await db.query(
  "SELECT 1 WHERE EXISTS(SELECT 1 FROM attachments a JOIN documents d ON d.id=a.\"documentID\" JOIN spaces s ON s.id=d.\"spaceID\" WHERE s.\"libraryID\"=$1 AND (a.\"relativePath\"=$2 OR a.\"thumbnailRelativePath\"=$2)) OR EXISTS(SELECT 1 FROM documents d JOIN spaces s ON s.id=d.\"spaceID\" WHERE s.\"libraryID\"=$1 AND (d.cover=$2 OR jsonb_path_exists(coalesce(d.\"tipTapJSON\",'{}'), '$.** ? (@ == $value)',jsonb_build_object('value',$2::text)) OR jsonb_path_exists(coalesce(d.\"appearanceJSON\",'{}'), '$.** ? (@ == $value)',jsonb_build_object('value',$2::text)) OR jsonb_path_exists(coalesce(d.\"cardStyleJSON\",'{}'), '$.** ? (@ == $value)',jsonb_build_object('value',$2::text)))) OR EXISTS(SELECT 1 FROM \"documentSnapshots\" sn JOIN documents d ON d.id=sn.\"documentID\" JOIN spaces s ON s.id=d.\"spaceID\" WHERE s.\"libraryID\"=$1 AND jsonb_path_exists(sn.\"tipTapJSON\", '$.** ? (@ == $value)',jsonb_build_object('value',$2::text))) OR EXISTS(SELECT 1 FROM templates t JOIN spaces s ON s.id=t.\"spaceID\" WHERE s.\"libraryID\"=$1 AND jsonb_path_exists(t.\"tipTapJSON\", '$.** ? (@ == $value)',jsonb_build_object('value',$2::text))) OR EXISTS(SELECT 1 FROM \"documentStyles\" st WHERE st.\"libraryID\"=$1 AND jsonb_path_exists(st.\"styleJSON\", '$.** ? (@ == $value)',jsonb_build_object('value',$2::text))) OR EXISTS(SELECT 1 FROM attachment_retained_paths r WHERE r.library_id=$1 AND r.relative_path=$2 AND r.retain_until>now()) OR EXISTS(SELECT 1 FROM sync_conflict_assets c WHERE c.library_id=$1 AND c.relative_path=$2)",
  [libraryID,path]);
 return !!r.rowCount;
}
async function queueUnreferencedPhysical(db:PoolClient,libraryID:string){
 const rows=(await db.query("DELETE FROM attachment_physical_objects p WHERE p.library_id=$1 AND NOT EXISTS(SELECT 1 FROM storage_objects a WHERE a.library_id=p.library_id AND a.object_key=p.object_key) AND NOT EXISTS(SELECT 1 FROM library_migration_assets a WHERE a.library_id=p.library_id AND a.object_key=p.object_key) RETURNING object_key",[libraryID])).rows;
 for(const row of rows)await db.query('INSERT INTO attachment_object_deletions(object_key) VALUES($1) ON CONFLICT DO NOTHING',[row.object_key]);
 return rows.length;
}
// Called inside the future permanent document purge transaction, before the document rows are removed.
// Does not itself delete documents or create fake sync tombstones.
export async function retireDocumentAttachments(db:PoolClient,s:ResourceScope,documentIDs:string[],tombstone:AttachmentTombstone){
 if(!documentIDs.length)return;
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+s.libraryID]);
 const documents=(await db.query('SELECT id FROM documents WHERE "spaceID"=$1 AND id=ANY($2::text[])',[s.spaceID,documentIDs])).rows;
 if(documents.length!==new Set(documentIDs).size)throw new Error('Purge attachment scope mismatch');
 const rows=(await db.query('SELECT a.*,coalesce(l.revision,1)::text AS revision FROM attachments a JOIN documents d ON d.id=a."documentID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE d."spaceID"=$1 AND d.id=ANY($2::text[])',[s.spaceID,documentIDs])).rows;
 for(const r of rows){
  const shared=await db.query("SELECT 1 FROM documents d JOIN spaces s ON s.id=d.\"spaceID\" WHERE s.\"libraryID\"=$1 AND NOT d.id=ANY($2::text[]) AND (jsonb_path_exists(d.\"tipTapJSON\", '$.** ? (@ == $value)',jsonb_build_object('value',$3::text)) OR jsonb_path_exists(d.\"tipTapJSON\", '$.** ? (@ == $value)',jsonb_build_object('value',$4::text))) LIMIT 1",[s.libraryID,documentIDs,r.id,r.relativePath]);
  if(shared.rowCount)throw new AccessError(409,'shared_attachment_reference_requires_reconciliation');
  await tombstone(db,s,r.id,(BigInt(r.revision)+1n).toString());
  for(const path of referencePaths(r))await db.query("INSERT INTO attachment_retained_paths(library_id,relative_path,retain_until) VALUES($1,$2,now()+interval '30 days') ON CONFLICT(library_id,relative_path) DO UPDATE SET retain_until=greatest(attachment_retained_paths.retain_until,excluded.retain_until)",[s.libraryID,path]);
 }
 const sessions=(await db.query('DELETE FROM attachment_upload_sessions WHERE space_id=$1 AND document_id=ANY($2::text[]) RETURNING staging_key',[s.spaceID,documentIDs])).rows;
 for(const session of sessions)await db.query('INSERT INTO attachment_object_deletions(object_key,queued_at) VALUES($1,now()+interval \'1 hour\') ON CONFLICT DO NOTHING',[session.staging_key]);
 await db.query('DELETE FROM attachment_lifecycle WHERE attachment_id=ANY($1::text[])',[rows.map(r=>r.id)]);
 await db.query('DELETE FROM attachments WHERE id=ANY($1::text[])',[rows.map(r=>r.id)]);
 await db.query('UPDATE attachment_asset_owners SET document_id=NULL WHERE library_id=$1 AND document_id=ANY($2::text[])',[s.libraryID,documentIDs]);
}
export async function cleanupLibrary(db:PoolClient,libraryID:string,tombstone?:AttachmentTombstone){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+libraryID]);
 const sessions=(await db.query("DELETE FROM attachment_upload_sessions WHERE library_id=$1 AND expires_at<now()-interval '1 hour' RETURNING staging_key",[libraryID])).rows;
 for(const row of sessions)await db.query('INSERT INTO attachment_object_deletions(object_key) VALUES($1) ON CONFLICT DO NOTHING',[row.staging_key]);
 if(tombstone){
  const rows=(await db.query("SELECT a.*,l.revision,d.\"spaceID\" FROM attachment_lifecycle l JOIN attachments a ON a.id=l.attachment_id JOIN documents d ON d.id=a.\"documentID\" JOIN spaces s ON s.id=d.\"spaceID\" WHERE s.\"libraryID\"=$1 AND l.deleted_at<now()-interval '30 days' ORDER BY l.deleted_at LIMIT 100",[libraryID])).rows;
  for(const row of rows){
   // A retained signed-upload session or shared editor reference must not be invalidated by cleanup.
   const active=(await db.query('SELECT 1 FROM attachment_upload_sessions WHERE replacement_id=$1 LIMIT 1',[row.id])).rowCount;
   if(active)continue;
   const refs=(await db.query("SELECT 1 FROM documents d JOIN spaces s ON s.id=d.\"spaceID\" WHERE s.\"libraryID\"=$1 AND (jsonb_path_exists(d.\"tipTapJSON\", '$.** ? (@ == $value)',jsonb_build_object('value',$2::text)) OR jsonb_path_exists(d.\"tipTapJSON\", '$.** ? (@ == $value)',jsonb_build_object('value',$3::text))) LIMIT 1",[libraryID,row.id,row.relativePath])).rowCount;
   if(refs)continue;
   await tombstone(db,{libraryID,spaceID:row.spaceID},row.id,(BigInt(row.revision)+1n).toString());
   await db.query('DELETE FROM attachment_lifecycle WHERE attachment_id=$1',[row.id]);
   await db.query('DELETE FROM attachments WHERE id=$1',[row.id]);
  }
 }
 await db.query("UPDATE attachment_lifecycle l SET saved_references='[]'::jsonb,recovery_until=NULL FROM attachments a,documents d,spaces s WHERE l.attachment_id=a.id AND a.\"documentID\"=d.id AND d.\"spaceID\"=s.id AND s.\"libraryID\"=$1 AND l.deleted_at IS NULL AND l.recovery_until<=now()",[libraryID]);
 await db.query('DELETE FROM attachment_retained_paths WHERE library_id=$1 AND retain_until<=now()',[libraryID]);
 // Keyset batch avoids repeatedly stopping at the same still-referenced rows.
 let cursor='';
 for(;;){
  const rows=(await db.query("SELECT relative_path FROM storage_objects WHERE library_id=$1 AND relative_path>$2 AND created_at<now()-interval '30 days' ORDER BY relative_path LIMIT 100",[libraryID,cursor])).rows;
  if(!rows.length)break;
  for(const row of rows){
   cursor=row.relative_path;if(await isPathReferenced(db,libraryID,cursor))continue;
   await db.query('DELETE FROM attachment_asset_owners WHERE library_id=$1 AND relative_path=$2',[libraryID,cursor]);
   await db.query('DELETE FROM storage_objects WHERE library_id=$1 AND relative_path=$2',[libraryID,cursor]);
  }
 }
 return {expiredSessions:sessions.length,physicalObjectsQueued:await queueUnreferencedPhysical(db,libraryID)};
}
export async function drainDeletionQueue(bucket:Bucket,transaction:Transaction){
 return transaction(async db=>{
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('penned-backup-io',0))");
  const rows=(await db.query('SELECT object_key FROM attachment_object_deletions WHERE queued_at<=now() ORDER BY queued_at LIMIT 100 FOR UPDATE SKIP LOCKED')).rows;
  for(const row of rows){
   try{
    const live=(await db.query('SELECT 1 FROM attachment_physical_objects WHERE object_key=$1 UNION ALL SELECT 1 FROM attachment_upload_sessions WHERE staging_key=$1',[row.object_key])).rowCount;
    if(live)throw new Error('Storage deletion references a live object');
    await bucket.remove(row.object_key);
    await db.query('DELETE FROM attachment_object_deletions WHERE object_key=$1',[row.object_key]);
   }catch{await db.query("UPDATE attachment_object_deletions SET attempts=attempts+1,queued_at=now()+interval '1 hour' WHERE object_key=$1",[row.object_key]);}
  }
  return rows.length;
 });
}
export async function sweepUnregisteredObjects(bucket:Bucket,transaction:Transaction){
 // Uploaders take a shared lock while publishing physical bytes. An exclusive lock prevents
 // deleting a successfully uploaded but not-yet-committed object.
 return transaction(async db=>{
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('penned-backup-io',0))");
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('attachment-io',0))");
  let removed=0;const cutoff=Date.now()-24*3600000;
  for(const prefix of ['objects/','staging/']){
   for await(const object of bucket.list(prefix)){
    if(object.modified.getTime()>cutoff)continue;
    const exists=(await db.query('SELECT 1 FROM attachment_physical_objects WHERE object_key=$1 UNION ALL SELECT 1 FROM attachment_upload_sessions WHERE staging_key=$1',[object.key])).rowCount;
    if(!exists){await bucket.remove(object.key);removed++;}
   }
  }
  return removed;
 });
}
export async function runAttachmentCleanup(bucket:Bucket,transaction:Transaction,tombstone?:AttachmentTombstone){
 const libraries=await transaction(async db=>(await db.query('SELECT id FROM libraries ORDER BY id')).rows.map(r=>r.id as string));
 for(const id of libraries)await transaction(db=>cleanupLibrary(db,id,tombstone));
 await drainDeletionQueue(bucket,transaction);
 await sweepUnregisteredObjects(bucket,transaction);
}
