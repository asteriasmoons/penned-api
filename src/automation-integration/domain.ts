import type {PoolClient} from 'pg';
import {randomUUID} from 'node:crypto';
import {AccessError} from '../auth/authorization.js';
import {documentRow, lockSpace, requireGrant, assertRevision, type ResourceScope} from '../resource-scope.js';
import {createDocument, documentTree, mutateBlocks, persistContent} from '../resource-documents.js';
import {cloneDocumentTree, independentContent, assetPaths, copyCollections} from '../resource-clone.js';
import {emptyContent, walk, type BlockEdit} from '../resource-content.js';
import {indexBlocks, type NodeJSON} from '../editor/blocks.js';
import {normalizedTag, reconcileTags, taskContexts} from '../resource-indexes.js';
import {taskRow} from '../resource-tasks.js';
import {attachmentRow,publicAttachment} from '../attachment-service.js';
import {requireService, type DownstreamServices} from '../api/downstream.js';

export const domainActionIDs = new Set(['documents.archive','documents.cover','blocks.duplicate','blocks.copy','blocks.nestedPage','organization.documentToSpace','organization.addTag','organization.removeTag','tasks.move','attachments.insert']);
const text=(v:unknown,name:string):string=>{if(typeof v!=='string'||!v||v.length>4096)throw new AccessError(422,'invalid_'+name);return v;};
const revision=(v:unknown)=>text(v,'revision');
function position(body:any,length:number){const i=body.index??length;if(!Number.isSafeInteger(i)||i<0||i>100000)throw new AccessError(422,'invalid_block_position');return {parentID:body.parentID??null,index:i};}
function locate(root:NodeJSON,id:string){const b=indexBlocks(root).find(b=>b.id===id);if(!b)throw new AccessError(404,'block_not_found');return {block:b,node:b.path.reduce((n,i)=>n.content![i],root)};}
function prune(root:NodeJSON,id:string):NodeJSON{
 const copy=structuredClone(root);
 const visit=(n:NodeJSON)=>{n.content=n.content?.filter(c=>c.attrs?.id!==id);for(const c of n.content??[])visit(c);if(n.content?.length===0&&['taskList','bulletList','orderedList'].includes(n.type))delete n.content;};visit(copy);
 const clean=(n:NodeJSON)=>{n.content=n.content?.filter(c=>!['taskList','bulletList','orderedList'].includes(c.type)||!!c.content?.length);for(const c of n.content??[])clean(c);if(!n.content?.length&&['doc','toggleItem','plainCallout','iconCallout','gridCard','listItem','taskItem','blockquote'].includes(n.type))n.content=emptyContent().content;};clean(copy);return copy;
}

// Domain operations run in the caller's existing database transaction. All writes
// retain canonical validation, indexes, revision checks and the existing sync ledger.
export async function runDomainAction(db:PoolClient,s:ResourceScope,action:string,p:any,services?:DownstreamServices,allowCrossSpace=false):Promise<any>{
 if(!domainActionIDs.has(action))throw new AccessError(422,'unknown_action');
 const b=p.body??{};
 requireGrant(s,'documents','write');await lockSpace(db,s);
 if(action==='tasks.move'){
  requireGrant(s,'tasks','write');requireGrant(s,'blocks','write');
  const t=await taskRow(db,s,text(p.taskID,'taskID'));
  if(t.metadataJSON.occurrenceID!==b.occurrenceID)throw new AccessError(409,'stale_occurrence');
  const source=await documentRow(db,s,t.documentID,false,true),target=await documentRow(db,s,text(b.documentID,'documentID'),false,true);
  assertRevision(source,revision(b.sourceRevision));assertRevision(target,revision(b.revision));
  const node=structuredClone(locate(source.tipTapJSON,t.blockID).node);
  const wrapper:NodeJSON={type:'taskList',attrs:{id:randomUUID()},content:[node]};
  // Add the destination reference first so removal cannot retire task/history IDs.
  if(source.id===target.id){
   const body=prune(source.tipTapJSON,t.blockID);const pos=position(b,body.content?.length??0);
   const {editBlocks}=await import('../resource-content.js');
   return persistContent(db,s,source,editBlocks(body,[{kind:'insert',...pos,node:wrapper}],true));
  }
  const inserted=await mutateBlocks(db,s,target.id,String(target.revision),[{kind:'insert',...position(b,target.tipTapJSON.content?.length??0),node:wrapper}]);
  await persistContent(db,s,source,prune(source.tipTapJSON,t.blockID));
  await db.query('UPDATE "documentTasks" SET "documentID"=$2,"blockID"=$3 WHERE id=$1',[t.id,target.id,t.blockID]);
  return {id:t.id,documentID:target.id,blockID:t.blockID,revision:String(inserted.revision)};
 }
 const documentID=text(p.documentID,'documentID'),doc=await documentRow(db,s,documentID,false,true);
 assertRevision(doc,revision(b.revision));
 if(action==='documents.archive')return (await db.query('UPDATE documents SET "isArchived"=$2,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision',[doc.id,b.archived!==false])).rows[0];
 if(action==='documents.cover'){
  const cover=b.cover==null?null:text(b.cover,'cover');
  if(cover!==null&&!(await db.query("SELECT 1 FROM storage_objects o JOIN attachment_asset_owners a USING(library_id,relative_path) WHERE o.library_id=$1 AND o.relative_path=$2 AND o.state='ready' AND a.space_id=$3",[s.libraryID,cover,s.spaceID])).rowCount)throw new AccessError(422,'invalid_attachment_reference');
  requireGrant(s,'attachments','read');return (await db.query('UPDATE documents SET cover=$2,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision',[doc.id,cover])).rows[0];
 }
 if(action==='organization.documentToSpace'){
  if(!allowCrossSpace)throw new AccessError(403,'cross_space_requires_account_session');
  const targetSpace=text(b.spaceID,'spaceID'),dest={...s,spaceID:targetSpace};await lockSpace(db,dest);
  if(targetSpace===s.spaceID)return {id:doc.id,spaceID:targetSpace,revision:String(doc.revision)};
  const rows=await documentTree(db,s,doc.id,true),ids=rows.map(d=>d.id),set=new Set(ids);
  if(rows.some(d=>d.dailyNoteDate||d.templateID))throw new AccessError(422,'special_document_space_transfer');
  for(const d of rows){
   requireGrant(s,'blocks','write');if(taskContexts(d.tipTapJSON).length)requireGrant(s,'tasks','write');
   const paths=assetPaths(d.tipTapJSON);if(paths.size||d.cover)requireGrant(s,'attachments','write');
  }
  const externalTasks=await db.query('SELECT 1 FROM "documentTaskReferences" a JOIN "documentTaskReferences" b ON b."taskID"=a."taskID" WHERE a."documentID"=ANY($1::text[]) AND NOT b."documentID"=ANY($1::text[]) LIMIT 1',[ids]);
  if(externalTasks.rowCount)throw new AccessError(409,'shared_task_cross_space');
  const memberships=await db.query('SELECT e."documentID",c."documentID" AS owner FROM "collectionEntries" e JOIN collections c ON c.id=e."collectionID" WHERE e."documentID"=ANY($1::text[]) OR c."documentID"=ANY($1::text[])',[ids]);
  if(memberships.rows.some(r=>!set.has(r.documentID)||!set.has(r.owner)))throw new AccessError(409,'collection_cross_space');
  if(memberships.rowCount)requireGrant(s,'collections','write');
  if(doc.parentDocumentID){const parent=await documentRow(db,s,doc.parentDocumentID,false,true);const body=structuredClone(parent.tipTapJSON);const remove=(n:NodeJSON)=>{n.content=n.content?.filter(c=>!(c.type==='pageReference'&&c.attrs?.documentID===doc.id));for(const c of n.content??[])remove(c);};remove(body);if(!body.content?.length)body.content=emptyContent().content;await persistContent(db,s,parent,body);}
  await db.query('UPDATE documents SET "spaceID"=$2,"folderID"=NULL,"parentDocumentID"=CASE WHEN id=$3 THEN NULL ELSE "parentDocumentID" END,revision=revision+1,"updatedAt"=now() WHERE id=ANY($1::text[])',[ids,targetSpace,doc.id]);
  await db.query('UPDATE attachment_asset_owners SET space_id=$2 WHERE library_id=$3 AND document_id=ANY($1::text[])',[ids,targetSpace,s.libraryID]);
  await db.query('UPDATE "calendarEventNotes" SET "spaceID"=$2 WHERE "documentID"=ANY($1::text[])',[ids,targetSpace]);
  for(const d of rows)await reconcileTags(db,dest,d.id,d.tipTapJSON);
  return {id:doc.id,spaceID:targetSpace,documentIDs:ids};
 }
 requireGrant(s,'blocks','write');
 if(action==='organization.addTag'||action==='organization.removeTag'){
  const tag=normalizedTag(text(b.tag,'tag')),root:NodeJSON=structuredClone(doc.tipTapJSON);
  const same=(n:NodeJSON)=>n.type==='inlineTag'&&typeof n.attrs?.name==='string'&&normalizedTag(n.attrs.name).normalized===tag.normalized;
  if(action.endsWith('removeTag')){const remove=(n:NodeJSON)=>{n.content=n.content?.filter(c=>!same(c));for(const c of n.content??[])remove(c);};remove(root);}
  else{let found=false;walk(root,n=>{if(same(n))found=true;});if(!found){const target=b.blockID?locate(root,b.blockID).node:undefined;if(target&&!['paragraph','heading','caption'].includes(target.type))throw new AccessError(422,'tag_requires_text_block');const paragraph=target??{type:'paragraph',attrs:{id:randomUUID()},content:[]};paragraph.content??=[];if(paragraph.content.length)paragraph.content.push({type:'text',text:' '});paragraph.content.push({type:'inlineTag',attrs:{id:randomUUID(),name:tag.clean,tagID:null}});if(!target){root.content??=[];root.content.push(paragraph);}}}
  return persistContent(db,s,doc,root);
 }
 if(action==='blocks.nestedPage'){
  const child=await createDocument(db,s,{title:b.title??'Untitled',parentDocumentID:doc.id,tipTapJSON:b.tipTapJSON??emptyContent()});
  const blockID=randomUUID();const result=await mutateBlocks(db,s,doc.id,String(doc.revision),[{kind:'insert',...position(b,doc.tipTapJSON.content?.length??0),node:{type:'pageReference',attrs:{id:blockID,documentID:child.id}}}]);
  return {id:child.id,blockID,parentDocumentID:doc.id,revision:String(result.revision)};
 }
 if(action==='attachments.insert'){
  requireGrant(s,'attachments','read');requireGrant(s,'attachments','write');const a=await attachmentRow(db,s,text(b.attachmentID??p.attachmentID,'attachmentID'));
  const attachment=publicAttachment(a);if(!('file' in attachment))throw new AccessError(404,'attachment_not_found');
  const blockID=randomUUID(),file=attachment.file;
  const result=await mutateBlocks(db,s,doc.id,String(doc.revision),[{kind:'insert',...position(b,doc.tipTapJSON.content?.length??0),node:{type:'attachment',attrs:{id:blockID,file}}}]);return {id:blockID,documentID:doc.id,revision:String(result.revision)};
 }
 const source=locate(doc.tipTapJSON,text(p.blockID,'blockID')),targetID=action==='blocks.copy'?text(b.documentID??doc.id,'target_documentID'):doc.id;
 const target=targetID===doc.id?doc:await documentRow(db,s,targetID,false,true);if(target.id!==doc.id)assertRevision(target,revision(b.targetRevision));
 const pages=new Map<string,string>();
 const copyAssets=services?.copyAssets;
 const root:NodeJSON={type:'doc',content:[source.node]};
 const childIDs=new Set<string>();walk(root,n=>{if(n.type==='pageReference'&&typeof n.attrs?.documentID==='string')childIDs.add(n.attrs.documentID);});
 for(const id of childIDs){const copy=await cloneDocumentTree(db,s,id,{parentID:target.id,folderID:target.folderID,copyAssets});for(const [old,next]of Object.entries(copy.documentIDs))pages.set(old,String(next));}
 const selectedCollections=new Set<string>();walk(root,n=>{if(n.type==='collection'&&typeof n.attrs?.collectionID==='string')selectedCollections.add(n.attrs.collectionID);});
 if(selectedCollections.size){
  requireGrant(s,'collections','read');requireGrant(s,'collections','write');
  const entries=await db.query('SELECT "documentID" FROM "collectionEntries" WHERE "collectionID"=ANY($1::text[]) ORDER BY position,"documentID"',[[...selectedCollections]]);
  for(const entry of entries.rows)if(!pages.has(entry.documentID)){const copy=await cloneDocumentTree(db,s,entry.documentID,{parentID:target.id,folderID:target.folderID,copyAssets});for(const [old,next]of Object.entries(copy.documentIDs))pages.set(old,String(next));}
 }
 const collections=selectedCollections.size?await copyCollections(db,s,new Map([[doc.id,target.id],...pages]),selectedCollections):new Map<string,string>();
 const paths=assetPaths(root);if(paths.size&&!copyAssets)throw new AccessError(503,'attachment_copy_service_required');
 const assets=paths.size?await copyAssets!(db,s,doc.id,target.id,paths):new Map<string,string>();
 const body=independentContent(root,pages,collections,new Map(),new Map(),assets).content![0];
 const index=action==='blocks.duplicate'?source.block.path.at(-1)!+1:target.tipTapJSON.content?.length??0;
 const parentID=action==='blocks.duplicate'?(source.block.parentBlockId??null):null;
 const result=await mutateBlocks(db,s,target.id,String(target.revision),[{kind:'insert',parentID:b.parentID??parentID,index:b.index??index,node:body}]);
 return {id:body.attrs?.id,documentID:target.id,revision:String(result.revision),documentIDs:Object.fromEntries(pages)};
}
