import {newResourceID} from './sync-identities.js';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AccessError } from './auth/authorization.js';
import { documentRow,folderRow,lockSpace,assertRevision,cleanTitle,requireGrant,type ResourceScope } from './resource-scope.js';
import { analyzeContent,validateContent,emptyContent,editBlocks,walk,hasComponents,type BlockEdit } from './resource-content.js';
import { reconcileTags,reconcileTaskReferences } from './resource-indexes.js';
import { indexBlocks,type NodeJSON } from './editor/blocks.js';
import {assertPublicContentMutation,isPublicContentOperation} from './public-content-boundaries.js';

export async function listDocuments(db:PoolClient,scope:ResourceScope,after:string|null,limit=50){
 requireGrant(scope,'documents','read');const n=Math.max(1,Math.min(100,limit));
 const result=await db.query('SELECT id,title,subtitle,icon,"parentDocumentID","folderID","updatedAt",revision,"dailyNoteDate" FROM documents WHERE "spaceID"=$1 AND NOT "isTrashed" AND NOT "isArchived" AND "templateID" IS NULL AND ($2::text IS NULL OR id>$2) ORDER BY id LIMIT $3',[scope.spaceID,after,n+1]);
 return {data:result.rows.slice(0,n),nextCursor:result.rows.length>n?result.rows[n-1].id:null,hasMore:result.rows.length>n};
}
export async function documentTree(db:PoolClient,scope:ResourceScope,id:string,includeInactive=false){
 await documentRow(db,scope,id,includeInactive);
 return (await db.query(`WITH RECURSIVE tree(id) AS(SELECT id FROM documents WHERE id=$1 AND "spaceID"=$2 UNION SELECT d.id FROM documents d JOIN tree p ON d."parentDocumentID"=p.id WHERE d."spaceID"=$2 AND ($3 OR (NOT d."isTrashed" AND NOT d."isArchived"))) SELECT d.* FROM tree JOIN documents d USING(id) ORDER BY d."sortOrder",d.id`,[id,scope.spaceID,includeInactive])).rows;
}
export async function checkContentReferences(db:PoolClient,scope:ResourceScope,id:string,root:NodeJSON){
 const pages=new Set<string>(),collections=new Set<string>(),paths=new Set<string>(),attachmentRefs:{id:string;path:string;preview:string|null}[]=[];
 walk(root,n=>{const a=n.attrs??{};
  if(n.type==='pageReference'&&typeof a.documentID==='string'&&a.documentID)pages.add(a.documentID);
  if(n.type==='collection'&&typeof a.collectionID==='string')collections.add(a.collectionID);
  const file=a.file as {relativePath?:string;previewPath?:string;attachmentID?:string}|undefined, clip=a.clipSource as {file?:{relativePath?:string}}|undefined;
  for(const path of [n.type==='attachment'?file?.relativePath:null,n.type==='attachment'?file?.previewPath:null,n.type==='plainCallout'?clip?.file?.relativePath:null,n.type==='plainCallout'?(clip?.file as any)?.previewPath:null,['divider','iconCallout','countdown'].includes(n.type)?a.imagePath:null])if(typeof path==='string'&&path)paths.add(path);
  const reference=n.type==='attachment'?file:n.type==='plainCallout'?(clip?.file as typeof file):undefined;
  if(reference&&typeof reference.relativePath==='string'&&reference.relativePath){if(typeof reference.attachmentID!=='string'||!reference.attachmentID)throw new AccessError(422,'invalid_attachment_reference');attachmentRefs.push({id:reference.attachmentID,path:reference.relativePath,preview:typeof reference.previewPath==='string'?reference.previewPath:null});}
 });
 for(const page of pages){const d=await documentRow(db,scope,page);if(d.parentDocumentID!==id)throw new AccessError(422,'page_reference_parent_mismatch');}
 for(const collection of collections){
  const r=await db.query('SELECT c."documentID" FROM collections c JOIN documents d ON d.id=c."documentID" WHERE c.id=$1 AND d."spaceID"=$2 AND NOT d."isTrashed"',[collection,scope.spaceID]);
  if(!r.rowCount)throw new AccessError(422,'invalid_collection_reference');
  if(isPublicContentOperation())walk(root,n=>{
   if(n.type!=='collection'||n.attrs?.collectionID!==collection)return;
   const attrs=n.attrs??={};
   if(attrs.documentID&&attrs.documentID!==r.rows[0].documentID)throw new AccessError(422,'invalid_collection_reference');
   attrs.documentID=r.rows[0].documentID;
  });
 }
 for(const path of paths){const r=await db.query("SELECT 1 FROM storage_objects o JOIN attachment_asset_owners a ON a.library_id=o.library_id AND a.relative_path=o.relative_path WHERE o.library_id=$1 AND o.relative_path=$2 AND o.state='ready' AND a.space_id=$3",[scope.libraryID,path,scope.spaceID]);if(!r.rowCount)throw new AccessError(422,'invalid_attachment_reference');}
 for(const ref of attachmentRefs){
  const r=await db.query('SELECT 1 FROM attachments a JOIN documents d ON d.id=a."documentID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE a.id=$1 AND a."relativePath"=$2 AND d."spaceID"=$3 AND NOT d."isTrashed" AND NOT d."isArchived" AND ($4::text IS NULL OR a."thumbnailRelativePath"=$4) AND l.deleted_at IS NULL',[ref.id,ref.path,scope.spaceID,ref.preview]);
  if(!r.rowCount)throw new AccessError(422,'invalid_attachment_reference');
 }
}
export async function allowsComponents(db:PoolClient,s:ResourceScope,row:any){
 if(row.dailyNoteDate!=null||row.templateID!=null)return true;
 if(!row.parentDocumentID)return false;
 const ancestors=await db.query('WITH RECURSIVE parents(id) AS (SELECT id FROM documents WHERE id=$1 AND "spaceID"=$2 UNION SELECT d."parentDocumentID" FROM documents d JOIN parents p ON p.id=d.id WHERE d."spaceID"=$2 AND d."parentDocumentID" IS NOT NULL) SELECT 1 FROM parents p JOIN documents d ON d.id=p.id WHERE d."dailyNoteDate" IS NOT NULL AND NOT d."isTrashed"',[row.parentDocumentID,s.spaceID]);
 return !!ancestors.rowCount;
}
// A generic block/document write may not mutate a separately permissioned resource.
function validateRelatedWriteGrants(s:ResourceScope,before:NodeJSON|null,after:NodeJSON){
 const signature=(root:NodeJSON|null,category:string)=>{
  const result:string[]=[];
  if(root)walk(root,n=>{
   const a=n.attrs??{};
   const relevant=category==='tasks'?n.type==='taskItem'&&a.trackedTask!=null:
    category==='collections'?n.type==='collection':
    n.type==='attachment'||(n.type==='plainCallout'&&(a.clipSource as any)?.file!=null)||(['divider','iconCallout','countdown'].includes(n.type)&&a.imagePath!=null);
   if(relevant)result.push(JSON.stringify(category==='attachments'&&isPublicContentOperation()?{type:n.type,file:n.type==='attachment'?a.file:n.type==='plainCallout'?(a.clipSource as any)?.file:undefined,imagePath:a.imagePath}:n));
  });
  return result.sort().join('\n');
 };
 for(const category of ['tasks','collections','attachments'])if(signature(before,category)!==signature(after,category))requireGrant(s,category,'write');
}
export async function persistContent(db:PoolClient,scope:ResourceScope,row:any,input:NodeJSON,options:{reconcileTasks?:boolean;skipReferences?:boolean}={}){
 const root=validateContent(input,await allowsComponents(db,scope,row));
 assertPublicContentMutation(row.tipTapJSON,root);
 validateRelatedWriteGrants(scope,row.tipTapJSON,root);
 if(!options.skipReferences)await checkContentReferences(db,scope,row.id,root);
 const a=analyzeContent(root);
 const result=await db.query(`UPDATE documents SET "tipTapJSON"=$2::jsonb,"plainText"=$3,"previewText"=$4,"wordCount"=$5,"characterCount"=$6,"estimatedReadingMinutes"=$7,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision,"updatedAt"`,[row.id,JSON.stringify(root),a.plainText,a.previewText,a.wordCount,a.characterCount,a.estimatedReadingMinutes]);
 await reconcileTags(db,scope,row.id,root);
 if(options.reconcileTasks!==false)await reconcileTaskReferences(db,scope,row.id,root);
 return result.rows[0];
}
export type DocumentDraft={title?:string;subtitle?:string|null;icon?:string|null;appearanceJSON?:unknown;cover?:string|null;cardStyleJSON?:unknown;folderID?:string|null;parentDocumentID?:string|null;tipTapJSON?:NodeJSON};
export async function createDocument(db:PoolClient,scope:ResourceScope,input:DocumentDraft,internal:{id?:string;dailyNoteDate?:string;templateID?:string|null;originID?:string|null;deferContent?:boolean}={}){
 requireGrant(scope,'documents','write');await lockSpace(db,scope);
 const parent=input.parentDocumentID?await documentRow(db,scope,input.parentDocumentID):null;
 if(parent?.isArchived)throw new AccessError(422,'parent_unavailable');
 const folderID=input.folderID??parent?.folderID??null;
 if(folderID)await folderRow(db,scope,folderID);
 const templateID=internal.templateID??parent?.templateID??null;
 const root=validateContent(input.tipTapJSON??emptyContent(),internal.dailyNoteDate!=null||templateID!=null);
 validateRelatedWriteGrants(scope,null,root);
 const id=internal.id??newResourceID(),a=analyzeContent(root);
 const r=await db.query(`INSERT INTO documents(id,title,subtitle,icon,cover,"appearanceJSON","cardStyleJSON","tipTapJSON","plainText","previewText","spaceID","folderID","parentDocumentID","createdAt","updatedAt","wordCount","characterCount","estimatedReadingMinutes","templateID","templateOriginID","dailyNoteDate") VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,now(),now(),$14,$15,$16,$17,$18,$19) RETURNING *`,[id,cleanTitle(input.title),input.subtitle??null,input.icon===undefined?'doc.text':input.icon,input.cover??null,input.appearanceJSON==null?null:JSON.stringify(input.appearanceJSON),input.cardStyleJSON==null?null:JSON.stringify(input.cardStyleJSON),JSON.stringify(root),a.plainText,a.previewText,scope.spaceID,folderID,parent?.id??null,a.wordCount,a.characterCount,a.estimatedReadingMinutes,templateID,internal.originID??null,internal.dailyNoteDate??null]);
 if(!internal.deferContent){await checkContentReferences(db,scope,id,root);await reconcileTags(db,scope,id,root);await reconcileTaskReferences(db,scope,id,root);}
 return r.rows[0];
}
export async function saveDocumentBody(db:PoolClient,scope:ResourceScope,id:string,revision:string,body:NodeJSON){
 requireGrant(scope,'documents','write');requireGrant(scope,'blocks','write');await lockSpace(db,scope);const row=await documentRow(db,scope,id,false,true);assertRevision(row,revision);return persistContent(db,scope,row,body);
}
export async function updateDocumentMetadata(db:PoolClient,scope:ResourceScope,id:string,revision:string,input:{title?:string;subtitle?:string|null;icon?:string|null;isFavorite?:boolean}){
 requireGrant(scope,'documents','write');await lockSpace(db,scope);const row=await documentRow(db,scope,id,false,true);assertRevision(row,revision);
 return (await db.query('UPDATE documents SET title=coalesce($2,title),subtitle=CASE WHEN $3 THEN $4 ELSE subtitle END,icon=CASE WHEN $5 THEN $6 ELSE icon END,"isFavorite"=coalesce($7,"isFavorite"),revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision,"updatedAt"',[id,input.title===undefined?null:cleanTitle(input.title),'subtitle'in input,input.subtitle??null,'icon'in input,input.icon??null,input.isFavorite??null])).rows[0];
}
export async function listBlocks(db:PoolClient,scope:ResourceScope,id:string){requireGrant(scope,'blocks','read');requireGrant(scope,'documents','read');const row=await documentRow(db,scope,id);return indexBlocks(row.tipTapJSON).map(b=>({...b,documentID:id,node:b.path.reduce((n,i)=>n.content![i],row.tipTapJSON as NodeJSON)}));}
export async function mutateBlocks(db:PoolClient,scope:ResourceScope,id:string,revision:string,edits:BlockEdit[]){
 requireGrant(scope,'blocks','write');requireGrant(scope,'documents','write');await lockSpace(db,scope);const row=await documentRow(db,scope,id,false,true);assertRevision(row,revision);const root=editBlocks(row.tipTapJSON,edits,await allowsComponents(db,scope,row));return persistContent(db,scope,row,root);
}
export async function moveDocument(db:PoolClient,scope:ResourceScope,id:string,revision:string,parentID:string|null,folderID:string|null){
 requireGrant(scope,'documents','write');await lockSpace(db,scope);const row=await documentRow(db,scope,id,false,true);assertRevision(row,revision);
 if(row.dailyNoteDate&&parentID)throw new AccessError(422,'daily_note_must_be_root');
 if(parentID){const parent=await documentRow(db,scope,parentID);if(parent.isArchived||parent.templateID!==row.templateID)throw new AccessError(422,'parent_unavailable');const descendants=await documentTree(db,scope,id,true);if(descendants.some(d=>d.id===parentID))throw new AccessError(422,'cyclic_document_move');folderID=parent.folderID;}
 if(folderID)await folderRow(db,scope,folderID);
 if(parentID!==row.parentDocumentID&&(await db.query('SELECT 1 FROM "collectionEntries" WHERE "documentID"=$1',[id])).rowCount)throw new AccessError(422,'collection_entry_move');
 if(parentID!==row.parentDocumentID){
  requireGrant(scope,'blocks','write');
  const tree=await documentTree(db,scope,id,true);
  const nextScope={...row,parentDocumentID:parentID};
  if(tree.some(d=>hasComponents(d.tipTapJSON))&&!await allowsComponents(db,scope,nextScope))throw new AccessError(422,'daily_note_component_only');
  const oldParent=row.parentDocumentID?await documentRow(db,scope,row.parentDocumentID,false,true):null;
  const newParent=parentID?await documentRow(db,scope,parentID,false,true):null;
  const moved=await db.query('UPDATE documents SET "parentDocumentID"=$2,"folderID"=$3,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision',[id,parentID,folderID]);
  if(oldParent){
   function remove(n:NodeJSON):NodeJSON|null{if(n.type==='pageReference'&&n.attrs?.documentID===id)return null;if(n.content)n.content=n.content.map(remove).filter((x):x is NodeJSON=>x!==null);return n;}
   const body=remove(structuredClone(oldParent.tipTapJSON))!;if(!body.content?.length)body.content=emptyContent().content;
   await persistContent(db,scope,oldParent,body);
  }
  if(newParent){const body:NodeJSON=structuredClone(newParent.tipTapJSON);let exists=false;walk(body,n=>{if(n.type==='pageReference'&&n.attrs?.documentID===id)exists=true;});if(!exists){body.content??=[];body.content.push({type:'pageReference',attrs:{id:newResourceID(),documentID:id}});await persistContent(db,scope,newParent,body);}}
  return moved.rows[0];
 }
 return (await db.query('UPDATE documents SET "folderID"=$2,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision',[id,folderID])).rows[0];
}
export async function trashDocument(db:PoolClient,scope:ResourceScope,id:string,revision:string){
 requireGrant(scope,'documents','write');await lockSpace(db,scope);assertRevision(await documentRow(db,scope,id,false,true),revision);const ids=(await documentTree(db,scope,id,true)).map(r=>r.id);
 await db.query('UPDATE documents SET "isTrashed"=true,"trashedAt"=now(),"trashBatchID"=$2,"updatedAt"=now(),revision=revision+1 WHERE id=ANY($1::text[]) AND NOT "isTrashed"',[ids,newResourceID()]);
 await db.query('UPDATE "dailyNoteSettings" SET "templateID"=NULL WHERE "templateID" IN (SELECT id FROM templates WHERE "rootDocumentID"=ANY($1::text[]))',[ids]);return {id,trashed:true,revision:String((await documentRow(db,scope,id,true)).revision)};
}
export async function restoreDocument(db:PoolClient,scope:ResourceScope,id:string,revision:string){
 requireGrant(scope,'documents','write');await lockSpace(db,scope);const row=await documentRow(db,scope,id,true,true);assertRevision(row,revision);
 if(!row.isTrashed)return {id,restored:true,revision:String(row.revision)};if(row.parentDocumentID&&(await documentRow(db,scope,row.parentDocumentID,true)).isTrashed)throw new AccessError(409,'restore_parent_first');
 const rows=(await documentTree(db,scope,id,true)).filter(d=>d.id===id||(d.isTrashed&&row.trashBatchID&&d.trashBatchID===row.trashBatchID));
 for(const d of rows)if(d.dailyNoteDate&&(await db.query('SELECT 1 FROM documents WHERE "spaceID"=$1 AND "dailyNoteDate"=$2 AND NOT "isTrashed" AND id<>$3',[scope.spaceID,d.dailyNoteDate,d.id])).rowCount)throw new AccessError(409,'daily_note_collision');
 await db.query('UPDATE documents SET "isTrashed"=false,"trashedAt"=NULL,"trashBatchID"=NULL,"updatedAt"=now(),revision=revision+1 WHERE id=ANY($1::text[])',[rows.map(d=>d.id)]);return {id,restored:true,revision:String((await documentRow(db,scope,id,true)).revision)};
}
