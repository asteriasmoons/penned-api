import {newResourceID} from '../sync-identities.js';
import {randomUUID} from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AccessError,authorize } from '../auth/authorization.js';
import * as D from '../resource-documents.js';
import * as F from '../resource-folders.js';
import * as T from '../resource-templates.js';
import * as C from '../resource-collections.js';
import * as K from '../resource-tasks.js';
import * as S from '../resource-styles.js';
import * as H from '../resource-history.js';
import * as Search from '../resource-search.js';
import {walk} from '../resource-content.js';
import {indexBlocks} from '../editor/blocks.js';
import {cloneDocumentTree} from '../resource-clone.js';
import {documentRow,folderRow,lockSpace,permitted,requireGrant} from '../resource-scope.js';
import {requireService,type DownstreamServices,type UploadInput} from './downstream.js';
import {attachmentRow,publicAttachment,listAttachments} from '../attachment-service.js';
import {attachmentRevision} from '../attachment-policy.js';
import * as W from '../webhook-service.js';
import {installContentTranslation} from './content-translation.js';
import {id,rev,title,obj,node,noBody,revision,nullableID,config,edit,parse,withRevision,checkRevision,listResult,selected,safetyLimit} from './behavior.js';
type Scope=Awaited<ReturnType<typeof authorize>>;
export type Context={db:PoolClient;s:Scope;p:Record<string,string>;q:Record<string,string>;b:any;mutation?:boolean;services?:DownstreamServices;upload?:UploadInput};
type Handler=(c:Context)=>Promise<any>;
export type Definition={schema:z.ZodType;run:Handler;list?:string[];queries?:string[];readback?:Handler;requiredKey?:boolean;requiresKey?:(body:any)=>boolean;async?:boolean;dependency?:string;transport?:'multipart'|'binary'};
const body=(shape:Record<string,z.ZodType>)=>z.object(shape).strict();
const string=title;
const optionalID=nullableID.optional();
const meta={title:string.optional(),subtitle:string.nullable().optional(),icon:string.nullable().optional(),isFavorite:z.boolean().optional()};
const draft=body({title:string.optional(),subtitle:string.nullable().optional(),icon:string.nullable().optional(),folderID:optionalID,parentDocumentID:optionalID,tipTapJSON:node.optional()});
const docFields=['id','title','subtitle','icon','cover','appearanceJSON','cardStyleJSON','folderID','parentDocumentID','createdAt','updatedAt','revision','isFavorite','dailyNoteDate','sortOrder'];
const docFilter=['title','folderID','parentDocumentID','isFavorite','dailyNoteDate','sortOrder'];
const pick=(row:any,keys:string[])=>Object.fromEntries(Object.entries(row).filter(([k])=>keys.includes(k)));
const one=(rows:any[],key:string,value:string)=>{const r=rows.find(x=>String(x[key])===value);if(!r)throw new AccessError(404,'resource_not_found');return r;};
const document=async(c:Context,id:string,includeTrashed=false)=>{const r=await documentRow(c.db,c.s,id,includeTrashed);if(r.isArchived||r.templateID||r.dailyNoteDate)throw new AccessError(404,'document_not_found');return r;};
const publicDoc=(c:Context,r:any)=>({...pick(r,docFields),...(permitted(c.s,'blocks','read')?pick(r,['tipTapJSON','plainText','previewText','wordCount','characterCount']):{})});
const readDoc:Handler=async c=>{
 const r=await documentRow(c.db,c.s,c.p.id);
 const kind=r.templateID?'template':r.dailyNoteDate?'dailyNote':'document';
 if(r.isArchived||kind!==(c.q.type??'document'))throw new AccessError(404,'document_not_found');
 if(kind==='template')requireGrant(c.s,'templates','read');if(kind==='dailyNote')requireGrant(c.s,'daily_notes','read');
 return publicDoc(c,r);
};
const readFolder:Handler=async c=>withRevision(pick(await folderRow(c.db,c.s,c.p.id),['id','spaceID','parentFolderID','title','icon','iconColorHex','createdAt','updatedAt','sortOrder']));
const readTemplate:Handler=async c=>withRevision(pick(await T.templateRow(c.db,c.s,c.p.id),['id','title','templateDescription','icon','category','isBuiltIn','rootDocumentID','createdAt','updatedAt']));
const readTask:Handler=async c=>K.taskRow(c.db,c.s,c.p.id);
const daily=async(c:Context)=>{T.civilDate(c.p.date);const r=await c.db.query('SELECT * FROM documents WHERE "spaceID"=$1 AND "dailyNoteDate"=$2 AND NOT "isTrashed" AND NOT "isArchived"',[c.s.spaceID,c.p.date]);if(!r.rowCount)throw new AccessError(404,'daily_note_not_found');return r.rows[0];};
const collection:Handler=async c=>withRevision(await C.getCollection(c.db,c.s,c.p.id));
const attachmentIncludeDeleted=(c:Context)=>{
 if(c.q.includeDeleted!==undefined&&!['true','false'].includes(c.q.includeDeleted))throw new AccessError(422,'invalid_include_deleted');
 return c.q.includeDeleted==='true';
};
const readAttachment:Handler=async c=>publicAttachment(await attachmentRow(c.db,c.s,c.p.id,attachmentIncludeDeleted(c)));
const attachments=async(c:Context,documentID?:string)=>listAttachments(c.db,c.s,documentID,attachmentIncludeDeleted(c));
const sha256=z.string().regex(/^[a-f0-9]{64}$/);
const signedStart={mode:z.literal('signed'),filename:string,mimeType:string.nullable().optional(),bytes:z.number().int().nonnegative(),sha256};
const signedComplete={mode:z.literal('complete'),uploadID:id};
const urlImport={mode:z.literal('url'),url:z.string().url().max(4096),filename:string.optional()};
const directFile={mode:z.literal('multipart').optional(),filename:string,mimeType:string.nullable().optional()};
const uploadSchema=(documentRequired:boolean)=>{
 const doc={documentID:documentRequired?id:id.optional()};
 return z.union([body({...directFile,...doc}),body({...signedStart,...doc}),body({...signedComplete,documentID:id.optional()}),body({...urlImport,...doc})]);
};
const replaceSchema=z.union([
 body({...revision,mode:z.literal('multipart'),filename:string,mimeType:string.nullable().optional()}),
 body({...revision,filename:string.optional(),restore:z.boolean().optional(),restoreReferences:z.boolean().optional()}),
 body({...signedStart,...revision}),
 body(signedComplete),
 body({...urlImport,...revision})
]);
const uploadAttachment:Handler=async c=>{
 const documentID=c.p.id??c.b.documentID??c.upload?.documentID;
 if(c.p.id&&((c.b.documentID&&c.b.documentID!==c.p.id)||(c.upload?.documentID&&c.upload.documentID!==c.p.id)))throw new AccessError(422,'invalid_document_id');
 if(c.b.mode==='complete')return requireService(c.services,'completeAttachmentUpload')(c.db,c.s,c.b.uploadID,documentID);
 if(!documentID)throw new AccessError(422,'invalid_document_id');
 if(c.b.mode==='signed')return requireService(c.services,'beginAttachmentUpload')(c.db,c.s,{...c.b,documentID});
 if(c.b.mode==='url')return requireService(c.services,'importAttachmentURL')(c.db,c.s,{documentID,url:c.b.url,filename:c.b.filename});
 if(!c.upload)throw new AccessError(422,'upload_required');
 return requireService(c.services,'uploadAttachment')(c.db,c.s,{...c.upload,documentID});
};
const replaceAttachment:Handler=async c=>{
 const attachmentID=c.p.id;
 if(c.b.mode==='complete')return requireService(c.services,'completeAttachmentUpload')(c.db,c.s,c.b.uploadID,undefined,attachmentID);
 await lockSpace(c.db,c.s);
 const row=await attachmentRow(c.db,c.s,attachmentID,!!c.b.restore,true);
 if(attachmentRevision(row)!==c.b.revision)throw new AccessError(412,'stale_revision');
 if(c.b.restoreReferences&&!c.b.restore||c.b.restore&&c.b.filename!==undefined)throw new AccessError(422,'invalid_attachment_restore');
 const replace={id:attachmentID,revision:c.b.revision};
 if(c.b.mode==='signed')return requireService(c.services,'beginAttachmentUpload')(c.db,c.s,{...c.b,documentID:row.documentID,replace});
 if(c.b.mode==='url')return requireService(c.services,'importAttachmentURL')(c.db,c.s,{documentID:row.documentID,url:c.b.url,filename:c.b.filename,replace});
 if(c.b.mode==='multipart'&&!c.upload)throw new AccessError(422,'upload_required');
 if(c.upload?.documentID&&c.upload.documentID!==row.documentID)throw new AccessError(422,'invalid_document_id');
 return requireService(c.services,'updateAttachment')(c.db,c.s,attachmentID,c.b.revision,{filename:c.b.filename,file:c.upload,restore:c.b.restore,restoreReferences:c.b.restoreReferences});
};
const attachmentDelivery=(c:Context)=>{
 const value=c.q.delivery??'stream';
 if(value!=='stream'&&value!=='signed')throw new AccessError(422,'invalid_delivery');
 return value;
};
const readItem=(kind:'fields'|'views'|'entries'):Handler=>async c=>{const d=await collection(c);const row=one(d[kind],kind==='entries'?'documentID':'id',c.p.itemId);return withRevision(kind==='entries'?{...row,values:d.values.filter((v:any)=>v.documentID===row.documentID)}:row);};
const listItems=(kind:'fields'|'views'|'entries'):Handler=>async c=>(await collection(c))[kind].map(withRevision);
const fieldBody={name:string,kind:z.enum(['text','number','select','multiSelect','date','checkbox','url','email']),configuration:obj,icon:string.optional()};
const viewBody={name:string,kind:z.enum(['table','gallery','kanban']),configuration:obj.optional()};
const values=z.array(z.object({fieldID:id,value:z.object({text:string,checked:z.boolean().nullable().optional(),optionIDs:z.array(id)}).strict()}).strict()).max(100);
const route=(run:Handler,options:Partial<Definition>={}):Definition=>({schema:noBody,run,...options});
const write=(schema:z.ZodType,run:Handler,options:Partial<Definition>={}):Definition=>route(run,{schema,...options});
const lockCheck=async(c:Context,read:Handler)=>{
 await lockSpace(c.db,c.s);
 // Internal revision validation may inspect a writable category without disclosing its content.
 const permissions=Object.fromEntries(Object.entries(c.s.permissions).map(([k,v])=>[k,v==='write'?'read_write':v]));
 checkRevision(await read({...c,s:{...c.s,permissions}}),c.b.revision);
};
const docBlock=async(c:Context)=>{const r=await documentRow(c.db,c.s,c.p.documentId);if(r.isArchived||r.templateID&&!permitted(c.s,'templates',c.mutation?'write':'read')||r.dailyNoteDate&&!permitted(c.s,'daily_notes',c.mutation?'write':'read'))throw new AccessError(404,'document_not_found');return r;};
const blockEdit=async(c:Context,edits:any[],optional=false)=>{await lockSpace(c.db,c.s);const r=await docBlock(c);const expected=c.b.revision??(optional?String(r.revision):undefined);if(!expected)throw new AccessError(428,'revision_required');const before=new Set(indexBlocks(r.tipTapJSON).map(b=>b.id));const result=await D.mutateBlocks(c.db,c.s,r.id,expected,edits);
 const next=await documentRow(c.db,c.s,r.id);const added=indexBlocks(next.tipTapJSON).filter(b=>!before.has(b.id)).map(b=>b.id);
 return {...result,documentID:r.id,...(added.length?{blockID:added[0],blockIDs:added}:{})};};
const blockList:Handler=async c=>{await docBlock(c);return D.listBlocks(c.db,c.s,c.p.documentId);};
const readBlock:Handler=async c=>one(await blockList(c),'id',c.p.blockId);
const bulk:Handler=async c=>{
 if(c.b.mode!=='partial')return blockEdit(c,c.b.edits);
 // Only independent insertions into distinct parents are eligible for partial execution.
 if(c.b.edits.some((e:any)=>e.kind!=='insert'||!e.parentID)||new Set(c.b.edits.map((e:any)=>e.parentID)).size!==c.b.edits.length)throw new AccessError(422,'interdependent_batch_requires_atomic');
 await lockSpace(c.db,c.s);const r=await docBlock(c);checkRevision(r,c.b.revision);const results=[];let revision=String(r.revision);
 for(const [index,e] of c.b.edits.entries()){await c.db.query('SAVEPOINT api_batch_item');try{const result=await D.mutateBlocks(c.db,c.s,r.id,revision,[e]);revision=String(result.revision);await c.db.query('RELEASE SAVEPOINT api_batch_item');results.push({index,status:'success'});}catch(err){await c.db.query('ROLLBACK TO SAVEPOINT api_batch_item');await c.db.query('RELEASE SAVEPOINT api_batch_item');if(!(err instanceof AccessError))throw err;results.push({index,status:'failed',code:err.code});}}
 return {id:r.id,revision,results};
};
export const handlers:Record<string,Definition>={
 get_v1_space:route(async c=>{const r=await c.db.query('SELECT id,title,"spaceDescription",icon,"createdAt","updatedAt" FROM spaces WHERE id=$1 AND "libraryID"=$2',[c.s.spaceID,c.s.libraryID]);return r.rows[0];}),
 get_v1_me:route(async c=>({connectionID:c.s.connectionId,keyID:c.s.keyId,spaceID:c.s.spaceID,permissions:c.s.permissions})),
 get_v1_capabilities:route(async c=>({permissions:c.s.permissions,spaceID:c.s.spaceID})),
 get_v1_documents:route(async c=>{
  const kind=c.q.type??'document';if(!['document','dailyNote','template'].includes(kind))throw new AccessError(422,'invalid_document_type');
  if(kind==='dailyNote')requireGrant(c.s,'daily_notes','read');if(kind==='template')requireGrant(c.s,'templates','read');
  let tag:string|null=null;if(c.q.tag!==undefined){requireGrant(c.s,'tags','read');requireGrant(c.s,'blocks','read');tag=c.q.tag.trim().replace(/^#/,'').normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');if(!tag)throw new AccessError(422,'invalid_tag');}
  const rows=await c.db.query(`SELECT d.* FROM documents d WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" AND (($2='document' AND d."templateID" IS NULL AND d."dailyNoteDate" IS NULL) OR ($2='dailyNote' AND d."dailyNoteDate" IS NOT NULL) OR ($2='template' AND d."templateID" IS NOT NULL)) AND ($3::text IS NULL OR EXISTS(SELECT 1 FROM "documentTagOccurrences" o JOIN "documentTagRecords" t ON t.id=o."tagID" WHERE o."documentID"=d.id AND t."spaceID"=$1 AND t."normalizedName"=$3)) ORDER BY d.id`,[c.s.spaceID,kind,tag]);
  return rows.rows.map(r=>pick(r,docFields));
 },{list:docFilter,queries:['type','tag']}),
 get_v1_documents_id:route(readDoc,{queries:['type']}),
 post_v1_documents:write(draft,async c=>{if(c.b.tipTapJSON)requireGrant(c.s,'blocks','write');if(c.b.parentDocumentID)await document(c,c.b.parentDocumentID);return D.createDocument(c.db,c.s,c.b);},{readback:async c=>publicDoc(c,await document(c,c.p.id))}),
 patch_v1_documents_id:write(body({...meta,...revision,tipTapJSON:node.optional()}),async c=>{await lockSpace(c.db,c.s);const r=await document(c,c.p.id);checkRevision(r,c.b.revision);let result:any={id:r.id,revision:r.revision};if(c.b.tipTapJSON)result=await D.saveDocumentBody(c.db,c.s,r.id,String(result.revision),c.b.tipTapJSON);if(Object.keys(meta).some(k=>k in c.b))result=await D.updateDocumentMetadata(c.db,c.s,r.id,String(result.revision),c.b);return result;},{readback:readDoc}),
 delete_v1_documents_id:write(body({...revision,permanent:z.boolean().optional()}),async c=>{if(c.b.permanent){await lockSpace(c.db,c.s);const r=await document(c,c.p.id,true);checkRevision(r,c.b.revision);return requireService(c.services,'purgeDocument')(c.db,c.s,c.p.id,c.b.revision);}await document(c,c.p.id);return D.trashDocument(c.db,c.s,c.p.id,c.b.revision);},{dependency:'transactional permanent purge written; verification pending'}),
 get_v1_documents_id_tree:route(async c=>{await document(c,c.p.id);return (await D.documentTree(c.db,c.s,c.p.id)).map(r=>pick(r,docFields));},{list:docFilter}),
 post_v1_documents_id_duplicate:write(body({title:string.optional(),parentID:optionalID,folderID:optionalID}),async c=>{await document(c,c.p.id);if(c.b.parentID)await document(c,c.b.parentID);requireGrant(c.s,'documents','read');requireGrant(c.s,'blocks','read');return cloneDocumentTree(c.db,c.s,c.p.id,{...c.b,copyAssets:c.services?.copyAssets});},{requiredKey:true,async:true,dependency:'Railway attachment adapter; final verification pending',readback:readDoc}),
 post_v1_documents_id_move:write(body({...revision,parentID:nullableID,folderID:nullableID}),async c=>{await document(c,c.p.id);if(c.b.parentID)await document(c,c.b.parentID);return D.moveDocument(c.db,c.s,c.p.id,c.b.revision,c.b.parentID,c.b.folderID);},{readback:readDoc,requiredKey:true}),
 post_v1_documents_id_restore:write(body(revision),async c=>{await document(c,c.p.id,true);return D.restoreDocument(c.db,c.s,c.p.id,c.b.revision);},{readback:readDoc}),
 get_v1_documents_id_revisions:route(async c=>{await document(c,c.p.id);return H.history(c.db,c.s,c.p.id);},{list:['reason','isAutomatic']}),
 get_v1_documents_id_revisions_revisionId:route(async c=>{await document(c,c.p.id);return H.readSnapshot(c.db,c.s,c.p.id,c.p.revisionId);}),
 post_v1_documents_id_revisions_revisionId_restore:write(body(revision),async c=>{await document(c,c.p.id);return H.restoreSnapshot(c.db,c.s,c.p.id,c.p.revisionId,c.b.revision);},{readback:readDoc}),
 get_v1_documents_documentId_blocks:route(async c=>(await blockList(c)).filter((r:any)=>r.path.length===1),{list:['type','id']}),
 get_v1_documents_documentId_blocks_tree:route(blockList,{list:['type','id']}),
 get_v1_documents_documentId_blocks_blockId:route(readBlock),
 post_v1_documents_documentId_blocks:write(body({revision:rev.optional(),parentID:nullableID.optional(),index:z.number().int().nonnegative().optional(),node}),async c=>{await lockSpace(c.db,c.s);const r=await docBlock(c);if(c.b.index===undefined&&c.b.parentID)throw new AccessError(422,'index_required');const index=c.b.index??(r.tipTapJSON.content??[]).length;return blockEdit(c,[{kind:'insert',parentID:c.b.parentID??null,index,node:c.b.node}],c.b.index===undefined&&!c.b.parentID);},{readback:readBlock}),
 patch_v1_documents_documentId_blocks_blockId:write(body({...revision,node}),async c=>blockEdit(c,[{kind:'replace',id:c.p.blockId,node:c.b.node}]),{readback:readBlock}),
 delete_v1_documents_documentId_blocks_blockId:write(body(revision),async c=>blockEdit(c,[{kind:'remove',id:c.p.blockId}])),
 post_v1_documents_documentId_blocks_blockId_move:write(body({...revision,parentID:nullableID,index:z.number().int().nonnegative()}),async c=>blockEdit(c,[{kind:'move',id:c.p.blockId,parentID:c.b.parentID,index:c.b.index}]),{readback:readBlock}),
 post_v1_documents_documentId_blocks_batch:write(body({...revision,mode:z.enum(['atomic','partial']).optional(),edits:z.array(edit).min(1).max(100)}),bulk,{requiredKey:true}),
 get_v1_folders:route(async c=>(await F.listFolders(c.db,c.s)).map(withRevision),{list:['title','parentFolderID','sortOrder']}),
 get_v1_folders_id:route(readFolder),
 post_v1_folders:write(body({title:string,parentFolderID:optionalID,icon:string.nullable().optional(),iconColorHex:string.nullable().optional()}),async c=>F.createFolder(c.db,c.s,c.b),{readback:readFolder}),
 patch_v1_folders_id:write(body({title:string.optional(),icon:string.nullable().optional(),iconColorHex:string.nullable().optional(),...revision}),async c=>{await lockCheck(c,readFolder);return F.updateFolder(c.db,c.s,c.p.id,c.b);},{readback:readFolder}),
 delete_v1_folders_id:write(body(revision),async c=>{await lockCheck(c,readFolder);return F.deleteFolder(c.db,c.s,c.p.id);},{requiredKey:true}),
 get_v1_folders_id_children:route(async c=>F.folderChildren(c.db,c.s,c.p.id)),
 post_v1_folders_id_move:write(body({...revision,parentID:nullableID}),async c=>{await lockCheck(c,readFolder);return F.moveFolder(c.db,c.s,c.p.id,c.b.parentID);},{readback:readFolder}),
 get_v1_daily_notes:route(async c=>T.listDailyNotes(c.db,c.s,c.q.start??'0001-01-01',c.q.end??'9999-12-31'),{list:['dailyNoteDate','title'],queries:['start','end']}),
 get_v1_daily_notes_date:route(async c=>publicDoc(c,await daily(c))),
 put_v1_daily_notes_date:write(noBody,async c=>T.createOrFindDailyNote(c.db,c.s,c.p.date,c.services?.copyAssets),{dependency:'Railway attachment adapter; final verification pending',requiredKey:true,readback:async c=>publicDoc(c,await daily(c))}),
 patch_v1_daily_notes_date:write(body({...meta,...revision}),async c=>{const r=await daily(c);return D.updateDocumentMetadata(c.db,c.s,r.id,c.b.revision,c.b);},{readback:async c=>publicDoc(c,await daily(c))}),
 delete_v1_daily_notes_date:write(body(revision),async c=>D.trashDocument(c.db,c.s,(await daily(c)).id,c.b.revision)),
 get_v1_daily_notes_settings:route(async c=>withRevision(await T.dailyNoteSettings(c.db,c.s))),
 put_v1_daily_notes_settings:write(body({templateID:nullableID,...revision}),async c=>{await lockSpace(c.db,c.s);const r=(await c.db.query('SELECT "spaceID","templateID" FROM "dailyNoteSettings" WHERE "spaceID"=$1',[c.s.spaceID])).rows[0]??{spaceID:c.s.spaceID,templateID:null};checkRevision(r,c.b.revision);return T.setDailyNoteTemplate(c.db,c.s,c.b.templateID);},{readback:async c=>withRevision(await T.dailyNoteSettings(c.db,c.s))}),
 get_v1_tasks:route(async c=>K.listTasks(c.db,c.s),{list:['checked','recurring','documentID','scheduledAt']}),
 get_v1_tasks_id:route(readTask),
 post_v1_tasks:write(body({documentID:id,...revision,text:string,config,existingBlockID:id.optional()}),async c=>{await document(c,c.b.documentID);return K.createTask(c.db,c.s,c.b.documentID,c.b.revision,c.b.text,c.b.config,c.b.existingBlockID);},{readback:readTask}),
 patch_v1_tasks_id:write(body({occurrenceID:id,config}),async c=>K.configureTask(c.db,c.s,c.p.id,c.b.occurrenceID,c.b.config),{readback:readTask}),
 delete_v1_tasks_id:write(body({occurrenceID:id}),async c=>K.deleteTask(c.db,c.s,c.p.id,c.b.occurrenceID)),
 get_v1_tasks_id_occurrences:route(async c=>K.listOccurrences(c.db,c.s,c.p.id)),
 post_v1_tasks_id_complete:write(body({occurrenceID:id}),async c=>K.setTaskOccurrence(c.db,c.s,c.p.id,c.b.occurrenceID,'completed'),{readback:readTask}),
 post_v1_tasks_id_skip:write(body({occurrenceID:id}),async c=>K.setTaskOccurrence(c.db,c.s,c.p.id,c.b.occurrenceID,'skipped'),{readback:readTask}),
 post_v1_tasks_id_reopen:write(body({occurrenceID:id}),async c=>K.setTaskOccurrence(c.db,c.s,c.p.id,c.b.occurrenceID,'reopen'),{readback:readTask}),
 get_v1_tasks_id_source:route(async c=>K.taskSource(c.db,c.s,c.p.id)),
 get_v1_templates:route(async c=>Promise.all((await T.listTemplates(c.db,c.s)).map(async r=>readTemplate({...c,p:{id:r.id}}))),{list:['title','category','isBuiltIn']}),
 get_v1_templates_id:route(readTemplate),
 post_v1_templates:write(body({title:string,description:string.optional(),category:string.optional(),icon:string.nullable().optional()}),async c=>T.createTemplate(c.db,c.s,c.b),{requiredKey:true,readback:readTemplate}),
 patch_v1_templates_id:write(body({title:string.optional(),description:string.optional(),category:string.optional(),...revision}),async c=>{await lockCheck(c,readTemplate);return T.updateTemplate(c.db,c.s,c.p.id,c.b);},{readback:readTemplate}),
 delete_v1_templates_id:write(body(revision),async c=>{await lockCheck(c,readTemplate);return T.deleteTemplate(c.db,c.s,c.p.id);},{requiredKey:true}),
 get_v1_templates_categories:route(async c=>Array.from(new Set((await T.listTemplates(c.db,c.s)).map(r=>r.category))).map(name=>({name})),{list:['name']}),
 get_v1_templates_id_blocks:route(async c=>{const t=await T.templateRow(c.db,c.s,c.p.id);requireGrant(c.s,'blocks','read');if(!t.rootDocumentID)throw new AccessError(503,'template_materialization_required');return D.listBlocks(c.db,c.s,t.rootDocumentID);},{list:['type','id']}),
 post_v1_templates_id_instantiate:write(body({title:string.optional(),parentID:optionalID,folderID:optionalID,appendToID:id.optional(),appendRevision:rev.optional()}),async c=>{if(c.b.parentID)await document(c,c.b.parentID);if(c.b.appendToID)await document(c,c.b.appendToID);return T.instantiateTemplate(c.db,c.s,c.p.id,c.b,c.services?.copyAssets);},{requiredKey:true,async:true,dependency:'Railway attachment adapter; final verification pending',readback:readDoc}),
 post_v1_templates_id_save_copy:write(body({title:string.optional()}),async c=>{
  requireGrant(c.s,'templates','read');requireGrant(c.s,'templates','write');await lockSpace(c.db,c.s);
  const source=await T.templateRow(c.db,c.s,c.p.id);if(!source.rootDocumentID)throw new AccessError(503,'gallery_template_bridge_required');
  const newID=newResourceID(),name=c.b.title??source.title+' Copy';
  await c.db.query('INSERT INTO templates(id,"spaceID",title,"templateDescription",icon,"tipTapJSON",category,"isBuiltIn","createdAt","updatedAt") VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,false,now(),now())',[newID,c.s.spaceID,name,source.templateDescription,source.icon,JSON.stringify({type:'doc',content:[{type:'paragraph'}]}),'My Templates']);
  const copy=await cloneDocumentTree(c.db,c.s,source.rootDocumentID,{title:name,parentID:null,folderID:null,templateID:newID,copyAssets:c.services?.copyAssets});
  await c.db.query('UPDATE templates SET "rootDocumentID"=$2 WHERE id=$1',[newID,copy.id]);return {id:newID,rootDocumentID:copy.id};
 },{requiredKey:true,async:true,dependency:'official gallery bridge; Railway asset adapter written',readback:readTemplate}),
 get_v1_templates_id_tree:route(async c=>{const t=await T.templateRow(c.db,c.s,c.p.id);if(!t.rootDocumentID)throw new AccessError(503,'template_materialization_required');return (await D.documentTree(c.db,c.s,t.rootDocumentID)).map(r=>pick(r,docFields));},{list:docFilter}),
 get_v1_styles:route(async c=>(await S.listStyles(c.db,c.s)).map(r=>pick(r,['id','title','isBuiltIn'])),{list:['title','isBuiltIn']}),
 post_v1_styles_id_apply:write(body({documentID:id,...revision}),async c=>{await document(c,c.b.documentID);return S.applyStyle(c.db,c.s,c.p.id,c.b.documentID,c.b.revision,c.services?.copyAssets);},{dependency:'Railway attachment adapter; final verification pending',readback:readDoc}),
 get_v1_collections:route(async c=>Promise.all((await C.listCollections(c.db,c.s)).map(async r=>({...r,revision:withRevision(await C.getCollection(c.db,c.s,r.id)).revision}))),{list:['name','documentID']}),
 get_v1_collections_id:route(collection),
 post_v1_collections:write(body({documentID:id,name:string,viewName:string,kind:viewBody.kind,...revision}),async c=>{await document(c,c.b.documentID);return C.createCollection(c.db,c.s,c.b.documentID,c.b.name,c.b.viewName,c.b.kind,c.b.revision);},{requiredKey:true,readback:collection}),
 patch_v1_collections_id:write(body({name:string,...revision}),async c=>{await lockCheck(c,collection);return C.renameCollection(c.db,c.s,c.p.id,c.b.name);},{readback:collection}),
 delete_v1_collections_id:write(body(revision),async c=>{await lockCheck(c,collection);return C.deleteCollection(c.db,c.s,c.p.id);},{requiredKey:true}),
 get_v1_collections_id_fields:route(listItems('fields'),{list:['name','kind','position']}),
 get_v1_collections_id_fields_itemId:route(readItem('fields')),
 post_v1_collections_id_fields:write(body(fieldBody),async c=>C.saveField(c.db,c.s,c.p.id,null,c.b),{readback:readItem('fields')}),
 patch_v1_collections_id_fields_itemId:write(body({...fieldBody,...revision,allowClearing:z.boolean().optional()}),async c=>{await lockCheck(c,readItem('fields'));return C.saveField(c.db,c.s,c.p.id,c.p.itemId,c.b,c.b.allowClearing);},{readback:readItem('fields')}),
 delete_v1_collections_id_fields_itemId:write(body(revision),async c=>{await lockCheck(c,readItem('fields'));return C.deleteField(c.db,c.s,c.p.id,c.p.itemId);}),
 get_v1_collections_id_views:route(listItems('views'),{list:['name','kind','position']}),
 get_v1_collections_id_views_itemId:route(readItem('views')),
 post_v1_collections_id_views:write(body(viewBody),async c=>C.saveView(c.db,c.s,c.p.id,null,c.b),{readback:readItem('views')}),
 patch_v1_collections_id_views_itemId:write(body({...viewBody,...revision}),async c=>{await lockCheck(c,readItem('views'));return C.saveView(c.db,c.s,c.p.id,c.p.itemId,c.b);},{readback:readItem('views')}),
 delete_v1_collections_id_views_itemId:write(body(revision),async c=>{await lockCheck(c,readItem('views'));return C.deleteView(c.db,c.s,c.p.id,c.p.itemId);}),
 get_v1_collections_id_entries:route(listItems('entries'),{list:['title','documentID','position']}),
 get_v1_collections_id_entries_itemId:route(readItem('entries')),
 post_v1_collections_id_entries:write(body({title:string,values:values.optional()}),async c=>{const r=await C.addEntry(c.db,c.s,c.p.id,c.b.title);for(const v of c.b.values??[])await C.saveValue(c.db,c.s,c.p.id,r.documentID,v.fieldID,v.value);return r;},{requiredKey:true,readback:readItem('entries')}),
 patch_v1_collections_id_entries_itemId:write(body({values,...revision}),async c=>{await lockCheck(c,readItem('entries'));for(const v of c.b.values)await C.saveValue(c.db,c.s,c.p.id,c.p.itemId,v.fieldID,v.value);const r=(await c.db.query('UPDATE documents SET revision=revision+1,"updatedAt"=now() WHERE id=$1 AND "spaceID"=$2 RETURNING id,revision',[c.p.itemId,c.s.spaceID])).rows[0];return {...r,collectionID:c.p.id};},{requiredKey:true,readback:readItem('entries')}),
 delete_v1_collections_id_entries_itemId:write(body(revision),async c=>C.removeEntry(c.db,c.s,c.p.id,c.p.itemId,c.b.revision)),
 get_v1_attachments:route(async c=>attachments(c),{list:['documentID','originalFileName','mimeType','fileSize','previewStatus'],queries:['includeDeleted']}),
 get_v1_attachments_id:route(readAttachment,{queries:['includeDeleted']}),
 post_v1_attachments:write(uploadSchema(true),uploadAttachment,{transport:'multipart',requiredKey:true,readback:readAttachment}),
 patch_v1_attachments_id:write(replaceSchema,replaceAttachment,{transport:'multipart',readback:readAttachment}),
 delete_v1_attachments_id:write(body({...revision,cascade:z.boolean().optional()}),async c=>requireService(c.services,'deleteAttachment')(c.db,c.s,c.p.id,c.b.revision,{cascade:c.b.cascade}),{requiredKey:true}),
 post_v1_documents_id_attachments:write(uploadSchema(false),uploadAttachment,{transport:'multipart',requiredKey:true,readback:readAttachment}),
 get_v1_attachments_id_content:route(async c=>requireService(c.services,'downloadAttachment')(c.db,c.s,c.p.id,'content',attachmentDelivery(c)),{transport:'binary',queries:['delivery']}),
 get_v1_attachments_id_thumbnail:route(async c=>requireService(c.services,'downloadAttachment')(c.db,c.s,c.p.id,'thumbnail',attachmentDelivery(c)),{transport:'binary',queries:['delivery']}),
 get_v1_documents_id_attachments:route(async c=>attachments(c,c.p.id),{list:['originalFileName','mimeType','fileSize','previewStatus'],queries:['includeDeleted']}),
 get_v1_documents_id_publication:route(async c=>{await document(c,c.p.id);return requireService(c.services,'readPublication')(c.db,c.s,c.p.id);},{dependency:'Existing publication authority bridge'}),
 get_v1_changes:route(async c=>requireService(c.services,'readChanges')(c.db,c.s,{cursor:c.q.cursor,limit:c.q.limit?Number(c.q.limit):safetyLimit}),{queries:['cursor','limit']}),
 get_v1_webhooks:route(async c=>W.listWebhooks(c.db,c.s),{list:['enabled','id']}),
 get_v1_webhooks_id:route(async c=>W.getWebhook(c.db,c.s,c.p.id)),
 post_v1_webhooks:write(body({destination:z.string().url().max(2048),categories:z.array(id).min(1).max(12),secret:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}),async c=>W.createWebhook(c.db,c.s,c.b),{requiredKey:true,readback:async c=>W.getWebhook(c.db,c.s,c.p.id)}),
 patch_v1_webhooks_id:write(body({...revision,destination:z.string().url().max(2048).optional(),categories:z.array(id).min(1).max(12).optional(),secret:z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),enabled:z.boolean().optional()}),async c=>W.updateWebhook(c.db,c.s,c.p.id,c.b),{readback:async c=>W.getWebhook(c.db,c.s,c.p.id)}),
 delete_v1_webhooks_id:write(body(revision),async c=>W.deleteWebhook(c.db,c.s,c.p.id,c.b.revision)),
 get_v1_webhooks_id_deliveries:route(async c=>W.listWebhookDeliveries(c.db,c.s,c.p.id),{list:['status','category','event']}),
 post_v1_webhooks_id_deliveries_deliveryId_retry:write(body(revision),async c=>W.retryWebhookDelivery(c.db,c.s,c.p.id,c.p.deliveryId,c.b.revision),{requiredKey:true}),
 get_v1_search:route(async c=>Search.searchResources(c.db,c.s,c.q.q??'',c.q.cursor??null,c.q.limit?Number(c.q.limit):safetyLimit),{queries:['q','cursor','limit']}),
 get_v1_ids_resolve:route(async c=>Search.resolveID(c.db,c.s,c.q.id??''),{queries:['id']}),
 get_v1_tags:route(async c=>{const rows=await Search.listTags(c.db,c.s);return [...new Map(rows.map(r=>[r.id,pick(r,['id','name','normalizedName'])])).values()];},{list:['name']}),
 get_v1_tags_name_matches:route(async c=>Search.listTags(c.db,c.s,c.p.name),{list:['documentID','blockID']}),
 get_v1_documents_id_links:route(async c=>{
  requireGrant(c.s,'blocks','read');const root=await document(c,c.p.id);const links:any[]=[];
  walk(root.tipTapJSON,n=>{if(n.type==='pageReference'&&typeof n.attrs?.documentID==='string')links.push({blockID:n.attrs.id,documentID:n.attrs.documentID,sourceDocumentID:root.id});});
  const result=[];for(const link of links){const r=await c.db.query('SELECT id,title FROM documents WHERE id=$1 AND "spaceID"=$2 AND NOT "isTrashed" AND NOT "isArchived" AND "templateID" IS NULL AND "dailyNoteDate" IS NULL',[link.documentID,c.s.spaceID]);if(r.rowCount)result.push({...link,title:r.rows[0].title});}return result;
 },{list:['documentID','blockID','sourceDocumentID','title']}),
 get_v1_documents_id_backlinks:route(async c=>{
  requireGrant(c.s,'blocks','read');await document(c,c.p.id);const rows=(await c.db.query('SELECT id,title,"tipTapJSON" FROM documents WHERE "spaceID"=$1 AND NOT "isTrashed" AND NOT "isArchived" AND "templateID" IS NULL AND "dailyNoteDate" IS NULL ORDER BY id',[c.s.spaceID])).rows;
  const result:any[]=[];for(const r of rows)walk(r.tipTapJSON,n=>{if(n.type==='pageReference'&&n.attrs?.documentID===c.p.id)result.push({documentID:c.p.id,sourceDocumentID:r.id,blockID:n.attrs.id,title:r.title});});return result;
 },{list:['sourceDocumentID','blockID','title']})
};
installContentTranslation(handlers);
