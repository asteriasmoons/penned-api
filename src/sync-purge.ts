import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {documentRow,assertRevision,lockSpace,requireGrant,type ResourceScope} from './resource-scope.js';
import {documentTree,persistContent} from './resource-documents.js';
import {retireDocumentAttachments,type AttachmentTombstone} from './attachment-cleanup.js';
import {walk} from './resource-content.js';
import type {NodeJSON} from './editor/blocks.js';
// The attachment DELETE trigger records the permanent tombstone atomically. This callback
// verifies that the retirement is scoped and that capture exists, without emitting it twice.
export const attachmentTombstone:AttachmentTombstone=async(db,s,id,_revision)=>{
 const r=await db.query('SELECT 1 FROM attachments a JOIN documents d ON d.id=a."documentID" JOIN spaces sp ON sp.id=d."spaceID" WHERE a.id=$1 AND d."spaceID"=$2 AND sp."libraryID"=$3',[id,s.spaceID,s.libraryID]);
 const trigger=await db.query("SELECT 1 FROM pg_trigger WHERE tgrelid='attachments'::regclass AND tgname='sync_capture' AND tgenabled<>'D'");
 if(!r.rowCount||!trigger.rowCount)throw new AccessError(409,'attachment_tombstone_capture_unavailable');
};
export async function purgeDocument(db:PoolClient,s:ResourceScope,id:string,revision:string){
 requireGrant(s,'documents','write');await lockSpace(db,s);
 const root=await documentRow(db,s,id,true,true);assertRevision(root,revision);
 const docs=await documentTree(db,s,id,true),ids=docs.map(d=>d.id as string);
 if(docs.some(d=>d.templateID))requireGrant(s,'templates','write');
 if(docs.some(d=>d.dailyNoteDate))requireGrant(s,'daily_notes','write');
 // Refuse template roots until their owning template has been retired; never silently delete a template.
 if((await db.query('SELECT 1 FROM templates WHERE "rootDocumentID"=ANY($1::text[]) LIMIT 1',[ids])).rowCount)throw new AccessError(409,'template_root_requires_template_deletion');
 const collectionIDs=(await db.query('SELECT id FROM collections WHERE "documentID"=ANY($1::text[])',[ids])).rows.map(r=>r.id);
 if(collectionIDs.length||(await db.query('SELECT 1 FROM "collectionEntries" WHERE "documentID"=ANY($1::text[]) LIMIT 1',[ids])).rowCount)requireGrant(s,'collections','write');
 const attachmentCount=(await db.query('SELECT 1 FROM attachments WHERE "documentID"=ANY($1::text[]) LIMIT 1',[ids])).rowCount;
 if(attachmentCount)requireGrant(s,'attachments','write');
 const taskIDs=(await db.query('SELECT DISTINCT "taskID" FROM "documentTaskReferences" WHERE "documentID"=ANY($1::text[]) UNION SELECT id FROM "documentTasks" WHERE "documentID"=ANY($1::text[])',[ids])).rows.map(r=>r.taskID);
 if(taskIDs.length)requireGrant(s,'tasks','write');
 // Any surviving document reference must be removed explicitly under the relevant grants.
 const survivors=(await db.query('SELECT * FROM documents WHERE "spaceID"=$1 AND NOT id=ANY($2::text[])',[s.spaceID,ids])).rows;
 for(const d of survivors){
  let changed=false;const body=structuredClone(d.tipTapJSON) as NodeJSON;
  walk(body,n=>{if(n.type==='pageReference'&&ids.includes(n.attrs?.documentID as string)){changed=true;n.attrs={...n.attrs,documentID:''};}});
  let sharedCollection=false;walk(body,n=>{if(n.type==='collection'&&collectionIDs.includes(n.attrs?.collectionID))sharedCollection=true;});
  if(sharedCollection)throw new AccessError(409,'shared_collection_reference_requires_removal');
  if(changed){requireGrant(s,'blocks','write');if(d.isArchived||d.isTrashed)throw new AccessError(409,'purge_reference_requires_reconciliation');if(d.templateID)requireGrant(s,'templates','write');if(d.dailyNoteDate)requireGrant(s,'daily_notes','write');await persistContent(db,s,d,body);}
 }
 await retireDocumentAttachments(db,s,ids,attachmentTombstone);
 await db.query('DELETE FROM "collectionValues" WHERE "documentID"=ANY($1::text[]) OR "fieldID" IN (SELECT id FROM "collectionFields" WHERE "collectionID"=ANY($2::text[]))',[ids,collectionIDs]);
 await db.query('DELETE FROM collection_field_history WHERE collection_id=ANY($1::text[])',[collectionIDs]);
 await db.query('DELETE FROM "collectionEntries" WHERE "documentID"=ANY($1::text[]) OR "collectionID"=ANY($2::text[])',[ids,collectionIDs]);
 await db.query('DELETE FROM "collectionViews" WHERE "collectionID"=ANY($1::text[])',[collectionIDs]);
 await db.query('DELETE FROM "collectionFields" WHERE "collectionID"=ANY($1::text[])',[collectionIDs]);
 await db.query('DELETE FROM collections WHERE id=ANY($1::text[])',[collectionIDs]);
 await db.query('DELETE FROM "documentTaskReferences" WHERE "documentID"=ANY($1::text[])',[ids]);
 for(const task of taskIDs){
  const refs=(await db.query('SELECT r."documentID",r."blockID",d."spaceID" FROM "documentTaskReferences" r JOIN documents d ON d.id=r."documentID" WHERE r."taskID"=$1 ORDER BY d."isTrashed",r."documentID",r."blockID"',[task])).rows;
  if(refs.some(r=>r.spaceID!==s.spaceID))throw new AccessError(409,'shared_task_scope_mismatch');
  if(refs.length)await db.query('UPDATE "documentTasks" SET "documentID"=$2,"blockID"=$3 WHERE id=$1 AND "documentID"=ANY($4::text[])',[task,refs[0].documentID,refs[0].blockID,ids]);
  else{await db.query('DELETE FROM "taskCompletions" WHERE "taskID"=$1',[task]);await db.query('DELETE FROM "documentTasks" WHERE id=$1',[task]);}
 }
 await db.query('DELETE FROM "documentTagOccurrences" WHERE "documentID"=ANY($1::text[])',[ids]);
 await db.query('DELETE FROM "taggedBlocks" WHERE "documentID"=ANY($1::text[])',[ids]);
 await db.query('DELETE FROM "documentTagRecords" t WHERE t."spaceID"=$1 AND NOT EXISTS(SELECT 1 FROM "documentTagOccurrences" o WHERE o."tagID"=t.id)',[s.spaceID]);
 await db.query('DELETE FROM "calendarEventNotes" WHERE "documentID"=ANY($1::text[])',[ids]);
 await db.query('DELETE FROM "documentSnapshots" WHERE "documentID"=ANY($1::text[])',[ids]);
 await db.query('DELETE FROM documents WHERE id=ANY($1::text[]) AND "spaceID"=$2',[ids,s.spaceID]);
 return {id,deleted:true as const};
}
