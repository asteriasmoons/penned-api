import type {PoolClient} from 'pg';
import {z} from 'zod';
import {AccessError} from './auth/authorization.js';
import type {AccountScope} from './account-service.js';
import {parse,node} from './api/behavior.js';
import {documentRow,folderRow,cleanTitle,type ResourceScope} from './resource-scope.js';
import {createDocument,persistContent,moveDocument,trashDocument,restoreDocument,updateDocumentMetadata} from './resource-documents.js';
import {civilDate,templateRow} from './resource-templates.js';
import {stylePaths,saveNativeStyle,renameNativeStyle,deleteNativeStyle} from './resource-styles.js';
import {selectView,restoreDeletedField} from './resource-collections.js';
import {createSnapshot} from './resource-history.js';
import {newResourceID} from './sync-identities.js';
import type {DownstreamServices} from './api/downstream.js';
import {requireService} from './api/downstream.js';
import {attachmentRow} from './attachment-service.js';
import {attachmentRevision,newPath} from './attachment-policy.js';
const id=z.string().min(1).max(256),text=z.string().max(4096),obj=z.record(z.string(),z.unknown());
const nullable=id.nullable().optional();
const title=text.refine(v=>!!v.trim());
const spaceMeta={title:title.optional(),description:text.nullable().optional(),icon:text.nullable().optional(),iconImageBase64:z.string().max(700000).nullable().optional(),sortOrder:z.number().finite().optional(),archived:z.boolean().optional()};
const documentMeta={title:title.optional(),subtitle:text.nullable().optional(),icon:text.nullable().optional(),isFavorite:z.boolean().optional(),cover:nullable,appearanceJSON:obj.nullable().optional(),cardStyleJSON:obj.nullable().optional(),sortOrder:z.number().finite().optional(),lastOpenedAt:z.string().datetime({offset:true}).nullable().optional(),isArchived:z.boolean().optional()};
const calendar=z.object({documentID:id,eventKey:id,calendarID:id,sourceID:id,localID:id,externalID:id,occurrenceKey:id}).strict();
const style=z.object({appearance:obj,cover:nullable}).strict();
const schema=<T extends Record<string,z.ZodType>>(fields:T)=>z.object(fields).strict();
async function ownedSpace(db:PoolClient,a:AccountScope,id:string){
 const row=(await db.query('SELECT * FROM spaces WHERE id=$1 AND "libraryID"=$2 FOR UPDATE',[id,a.libraryID])).rows[0];
 if(!row)throw new AccessError(404,'space_not_found');return row;
}
async function readyPaths(db:PoolClient,a:AccountScope,paths:Set<string>,spaceID?:string){
 for(const path of paths){
  const r=await db.query("SELECT 1 FROM storage_objects o LEFT JOIN attachment_asset_owners a ON a.library_id=o.library_id AND a.relative_path=o.relative_path WHERE o.library_id=$1 AND o.relative_path=$2 AND o.state='ready' AND ($3::text IS NULL OR a.space_id=$3)",[a.libraryID,path,spaceID??null]);
  if(!r.rowCount)throw new AccessError(422,'invalid_attachment_reference');
 }
}
function appearancePaths(b:any){
 const paths=new Set<string>();for(const p of [b.cover,b.appearanceJSON?.editorBackground?.imagePath,b.appearanceJSON?.innerPageBackground?.imagePath,b.cardStyleJSON?.background?.imagePath])if(typeof p==='string'&&p)paths.add(p);return paths;
}
function iconBytes(raw:string|null|undefined){if(raw==null)return null;const b=Buffer.from(raw,'base64');if(b.length>512*1024||b.toString('base64')!==raw)throw new AccessError(422,'invalid_space_icon');return b;}
export async function runNativeCommand(db:PoolClient,a:AccountScope,s:ResourceScope,m:{operation:string;params:Record<string,string>;body:unknown},services?:DownstreamServices):Promise<any>{
 const p=m.params;
 switch(m.operation){
 case 'native_space_create':{
  const b=parse(schema({...spaceMeta,title}),m.body),spaceID=s.spaceID;
  if(b.archived)throw new AccessError(422,'cannot_create_archived_space');
  await db.query('INSERT INTO spaces(id,"libraryID",title,"spaceDescription",icon,"iconImageData","sortOrder","createdAt","updatedAt") VALUES($1,$2,$3,$4,$5,$6,$7,now(),now())',[spaceID,a.libraryID,b.title.trim(),b.description??null,b.icon??null,iconBytes(b.iconImageBase64),b.sortOrder??0]);return {id:spaceID};
 }
 case 'native_space_update':{
  const b=parse(schema(spaceMeta),m.body),old=await ownedSpace(db,a,s.spaceID);
  if(b.archived===true){
   const active=(await db.query('SELECT count(*)::int AS n FROM spaces WHERE "libraryID"=$1 AND NOT "isArchived" AND id<>$2',[a.libraryID,s.spaceID])).rows[0].n;
   if(!active)throw new AccessError(409,'last_active_space');
   const def=(await db.query('SELECT "spaceID" FROM "librarySpaceDefaults" WHERE "libraryID"=$1',[a.libraryID])).rows[0];
   if(def?.spaceID===s.spaceID)throw new AccessError(409,'choose_default_space_first');
  }
  await db.query('UPDATE spaces SET title=$3,"spaceDescription"=$4,icon=$5,"iconImageData"=$6,"sortOrder"=$7,"isArchived"=$8,"updatedAt"=now() WHERE id=$1 AND "libraryID"=$2',[s.spaceID,a.libraryID,b.title?.trim()??old.title,'description'in b?b.description:old.spaceDescription,'icon'in b?b.icon:old.icon,'iconImageBase64'in b?iconBytes(b.iconImageBase64):old.iconImageData,b.sortOrder??old.sortOrder,b.archived??old.isArchived]);return {id:s.spaceID};
 }
 case 'native_space_delete':{
  await ownedSpace(db,a,s.spaceID);parse(schema({}),m.body);
  // Destructive removal of a populated Space must first use resource-level purge/transfer commands.
  const active=(await db.query('SELECT count(*)::int AS n FROM spaces WHERE "libraryID"=$1 AND NOT "isArchived" AND id<>$2',[a.libraryID,s.spaceID])).rows[0].n;
  if(!active)throw new AccessError(409,'last_active_space');
  const occupied=(await db.query('SELECT 1 FROM documents WHERE "spaceID"=$1 UNION ALL SELECT 1 FROM folders WHERE "spaceID"=$1 UNION ALL SELECT 1 FROM templates WHERE "spaceID"=$1 UNION ALL SELECT 1 FROM api_connections WHERE "spaceID"=$1 UNION ALL SELECT 1 FROM attachment_asset_owners WHERE space_id=$1 UNION ALL SELECT 1 FROM "librarySpaceDefaults" WHERE "spaceID"=$1 LIMIT 1',[s.spaceID])).rowCount;
  if(occupied)throw new AccessError(409,'space_requires_resource_retirement');
  await db.query('DELETE FROM "dailyNoteSettings" WHERE "spaceID"=$1',[s.spaceID]);
  await db.query('DELETE FROM "documentTagRecords" WHERE "spaceID"=$1',[s.spaceID]);
  await db.query('DELETE FROM spaces WHERE id=$1 AND "libraryID"=$2',[s.spaceID,a.libraryID]);return {id:s.spaceID,deleted:true};
 }
 case 'native_library_default':{
  const b=parse(schema({spaceID:id}),m.body);if(p.id!==a.libraryID)throw new AccessError(404,'library_not_found');const space=await ownedSpace(db,a,b.spaceID);if(space.isArchived)throw new AccessError(409,'space_archived');
  await db.query('INSERT INTO "librarySpaceDefaults"("libraryID","spaceID") VALUES($1,$2) ON CONFLICT("libraryID") DO UPDATE SET "spaceID"=excluded."spaceID"',[a.libraryID,b.spaceID]);return {id:a.libraryID,spaceID:b.spaceID};
 }
 case 'native_style_create':{
  const b=parse(schema({title,definition:style}),m.body);
  const paths=stylePaths(b.definition);await readyPaths(db,a,paths);
  const aliases=new Map<string,string>();
  for(const path of paths){
   const target=newPath(path);
   const result=await db.query("INSERT INTO storage_objects(library_id,object_key,relative_path,byte_count,sha256,content_type,state) SELECT library_id,object_key,$3,byte_count,sha256,content_type,state FROM storage_objects WHERE library_id=$1 AND relative_path=$2 AND state='ready' RETURNING relative_path",[a.libraryID,path,target]);
   if(!result.rowCount)throw new AccessError(422,'invalid_style_asset');
   aliases.set(path,target);
  }
  return saveNativeStyle(db,a,b.title,b.definition,aliases,p.id);
 }
 case 'native_style_rename':{const b=parse(schema({title}),m.body);return renameNativeStyle(db,a,p.id,b.title);}
 case 'native_style_delete':parse(schema({}),m.body);return deleteNativeStyle(db,a,p.id);
 case 'native_calendar_create':
 case 'native_calendar_update':{
  const b=parse(calendar,m.body);await documentRow(db,s,b.documentID);
  if(m.operation==='native_calendar_create'){
   const recordID=p.id;
   await db.query('INSERT INTO "calendarEventNotes"(id,"documentID","spaceID","eventKey","calendarID","sourceID","localID","externalID","occurrenceKey","createdAt") VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now())',[recordID,b.documentID,s.spaceID,b.eventKey,b.calendarID,b.sourceID,b.localID,b.externalID,b.occurrenceKey]);return {id:recordID};
  }
  const row=await db.query('UPDATE "calendarEventNotes" SET "documentID"=$3,"eventKey"=$4,"calendarID"=$5,"sourceID"=$6,"localID"=$7,"externalID"=$8,"occurrenceKey"=$9 WHERE id=$1 AND "spaceID"=$2 RETURNING id',[p.id,s.spaceID,b.documentID,b.eventKey,b.calendarID,b.sourceID,b.localID,b.externalID,b.occurrenceKey]);if(!row.rowCount)throw new AccessError(404,'calendar_note_not_found');return row.rows[0];
 }
 case 'native_calendar_delete':{
  parse(schema({}),m.body);const row=await db.query('DELETE FROM "calendarEventNotes" WHERE id=$1 AND "spaceID"=$2 RETURNING id',[p.id,s.spaceID]);if(!row.rowCount)throw new AccessError(404,'calendar_note_not_found');return {id:p.id,deleted:true};
 }
 case 'native_document_create':{
  const b=parse(schema({...documentMeta,parentDocumentID:nullable,folderID:nullable,templateID:nullable,dailyNoteDate:z.string().optional(),templateOriginID:nullable,tipTapJSON:node.optional()}),m.body);
  if(b.templateID)await templateRow(db,s,b.templateID);
  if(b.templateOriginID)await templateRow(db,s,b.templateOriginID);
  if(b.dailyNoteDate){civilDate(b.dailyNoteDate);if(b.templateID||b.parentDocumentID)throw new AccessError(422,'invalid_daily_note_root');}
  if(b.parentDocumentID&&b.templateID){const parent=await documentRow(db,s,b.parentDocumentID);if(parent.templateID!==b.templateID)throw new AccessError(422,'template_parent_mismatch');}
  await readyPaths(db,a,appearancePaths(b),s.spaceID);
  const d=await createDocument(db,s,b,{id:p.id,dailyNoteDate:b.dailyNoteDate,templateID:b.templateID,originID:b.templateOriginID});
  if(b.isFavorite!==undefined||b.sortOrder!==undefined||b.lastOpenedAt!==undefined||b.isArchived!==undefined)await db.query('UPDATE documents SET "isFavorite"=$2,"sortOrder"=$3,"lastOpenedAt"=$4,"isArchived"=$5,revision=revision+1 WHERE id=$1',[d.id,b.isFavorite??false,b.sortOrder??0,b.lastOpenedAt??null,b.isArchived??false]);
  return {id:d.id,revision:String((await documentRow(db,s,d.id,true)).revision)};
 }
 case 'native_document_update':{
  const b=parse(schema({...documentMeta,tipTapJSON:node.optional()}),m.body);
  let row=await documentRow(db,s,p.id,false,true);await readyPaths(db,a,appearancePaths(b),s.spaceID);
  if(b.tipTapJSON){await persistContent(db,s,row,b.tipTapJSON);row=await documentRow(db,s,p.id,false,true);}
  if(['title','subtitle','icon','isFavorite'].some(k=>k in b)){await updateDocumentMetadata(db,s,p.id,String(row.revision),b);row=await documentRow(db,s,p.id,false,true);}
  const fields=['cover','appearanceJSON','cardStyleJSON','sortOrder','lastOpenedAt','isArchived'] as const;
  if(fields.some(k=>k in b)){
   const result=await db.query('UPDATE documents SET cover=$2,"appearanceJSON"=$3::jsonb,"cardStyleJSON"=$4::jsonb,"sortOrder"=$5,"lastOpenedAt"=$6,"isArchived"=$7,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision',[p.id,'cover'in b?b.cover:row.cover,JSON.stringify('appearanceJSON'in b?b.appearanceJSON:row.appearanceJSON),JSON.stringify('cardStyleJSON'in b?b.cardStyleJSON:row.cardStyleJSON),b.sortOrder??row.sortOrder,'lastOpenedAt'in b?b.lastOpenedAt:row.lastOpenedAt,b.isArchived??row.isArchived]);return result.rows[0];
  }
  return {id:p.id,revision:String(row.revision)};
 }
 case 'native_document_move':{
  const b=parse(schema({parentID:id.nullable(),folderID:id.nullable()}),m.body),row=await documentRow(db,s,p.id);return moveDocument(db,s,p.id,String(row.revision),b.parentID,b.folderID);
 }
 case 'native_document_trash':{parse(schema({}),m.body);const d=await documentRow(db,s,p.id);return trashDocument(db,s,p.id,String(d.revision));}
 case 'native_document_restore':{parse(schema({}),m.body);const d=await documentRow(db,s,p.id,true);return restoreDocument(db,s,p.id,String(d.revision));}
 case 'native_document_purge':{parse(schema({}),m.body);const d=await documentRow(db,s,p.id,true);return requireService(services,'purgeDocument')(db,s,p.id,String(d.revision));}
 case 'native_attachment_update':{
  const b=parse(schema({filename:title}),m.body),r=await attachmentRow(db,s,p.id,false,true);
  return requireService(services,'updateAttachment')(db,s,p.id,attachmentRevision(r),{filename:b.filename});
 }
 case 'native_attachment_restore':{
  const b=parse(schema({restoreReferences:z.boolean().optional()}),m.body),r=await attachmentRow(db,s,p.id,true,true);
  return requireService(services,'updateAttachment')(db,s,p.id,attachmentRevision(r),{restore:true,restoreReferences:b.restoreReferences});
 }
 case 'native_attachment_delete':{
  const b=parse(schema({cascade:z.boolean().optional()}),m.body),r=await attachmentRow(db,s,p.id,false,true);
  return requireService(services,'deleteAttachment')(db,s,p.id,attachmentRevision(r),{cascade:b.cascade});
 }
 case 'native_collection_select_view':parse(schema({}),m.body);return selectView(db,s,p.id,p.itemId);
 case 'native_collection_restore_field':{const b=parse(schema({recoveryID:id}),m.body);return restoreDeletedField(db,s,p.id,b.recoveryID);}
 case 'native_snapshot_create':{const b=parse(schema({documentID:id,reason:z.enum(['automatic','manual','beforeDestructiveReplacement','beforeMigration','recovery'])}),m.body);return createSnapshot(db,s,b.documentID,b.reason,p.id);}
 case 'native_snapshot_delete':{
  parse(schema({}),m.body);const r=await db.query('DELETE FROM "documentSnapshots" sn USING documents d WHERE sn.id=$1 AND sn."documentID"=d.id AND d."spaceID"=$2 RETURNING sn.id',[p.id,s.spaceID]);if(!r.rowCount)throw new AccessError(404,'snapshot_not_found');return {id:p.id,deleted:true};
 }
 default:throw new AccessError(422,'native_mutation_not_supported');
 }
}
