import {newResourceID} from './sync-identities.js';
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {documentRow,folderRow,lockSpace,requireGrant,type ResourceScope} from './resource-scope.js';
import {documentTree,createDocument,persistContent} from './resource-documents.js';
import {walk,hasComponents,validateContent,emptyContent} from './resource-content.js';
import {taskContexts} from './resource-indexes.js';
import type {NodeJSON} from './editor/blocks.js';
export type IDMap=Map<string,string>;
// Stage 6 supplies an atomic object-copy coordinator; the resource clone never silently drops files.
export type AssetCopy=(db:PoolClient,scope:ResourceScope,sourceDocumentID:string,targetDocumentID:string,paths:Set<string>,kind?:'document'|'style'|'template')=>Promise<IDMap>;
export function replaceMapped(value:any,ids:IDMap):any{
 if(typeof value==='string')return ids.get(value)??value;
 if(Array.isArray(value))return value.map(v=>replaceMapped(v,ids));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replaceMapped(v,ids)]));
 return value;
}
export function assetPaths(root:NodeJSON){
 const out=new Set<string>();
 walk(root,n=>{const a=n.attrs??{},f=a.file as any,clip=a.clipSource as any;
 for(const path of [n.type==='attachment'?f?.relativePath:null,n.type==='attachment'?f?.previewPath:null,n.type==='plainCallout'?clip?.file?.relativePath:null,n.type==='plainCallout'?clip?.file?.previewPath:null,['divider','iconCallout','countdown'].includes(n.type)?a.imagePath:null])if(typeof path==='string'&&path)out.add(path);});
 return out;
}
export function independentContent(input:NodeJSON,pages:IDMap,collections:IDMap,tasks:IDMap,occurrences:IDMap,assets:IDMap,resetResponses=false){
 const root=structuredClone(input);
 const projection=root.attrs?.taskHistoryProjection as {taskID?:string;occurrences?:string[]}|undefined;
 const removed=new Set(projection?.occurrences??[]);
 function prune(n:NodeJSON):NodeJSON|null{
  if(typeof n.attrs?.id==='string'&&removed.has(n.attrs.id))return null;
  if(n.content){n.content=n.content.map(prune).filter((x):x is NodeJSON=>x!==null);
   if(!n.content.length&&['taskList','bulletList','orderedList'].includes(n.type))return null;
   if(!n.content.length&&['blockquote','plainCallout','toggleItem','taskItem','listItem','tableCell','tableHeader'].includes(n.type))n.content=[{type:'paragraph',attrs:{id:newResourceID()}}];
  }
  return n;
 }
 if(projection){prune(root);if(root.attrs){if(projection.taskID&&tasks.has(projection.taskID))root.attrs.taskHistoryProjection={taskID:tasks.get(projection.taskID),occurrences:[]};else delete root.attrs.taskHistoryProjection;}}
 if(!root.content?.length)root.content=emptyContent().content;
 walk(root,n=>{
  if(n.type==='doc'||n.type==='text')return;
  const a=n.attrs??={};if(typeof a.id==='string')a.id=newResourceID();
  if(n.type==='pageReference'&&typeof a.documentID==='string')a.documentID=pages.get(a.documentID)??'';
  if(n.type==='collection'&&typeof a.collectionID==='string'&&collections.has(a.collectionID)){
   a.collectionID=collections.get(a.collectionID);if(typeof a.documentID==='string')a.documentID=pages.get(a.documentID)??a.documentID;
  }
  if(n.type==='taskItem'&&a.trackedTask){const task=a.trackedTask as any;const old=task.id;
   if(!tasks.has(old))tasks.set(old,newResourceID());if(!occurrences.has(old))occurrences.set(old,newResourceID());
   a.trackedTask={...task,id:tasks.get(old),occurrenceID:occurrences.get(old),history:[]};
  }
  if(n.type==='templateComponent'&&resetResponses)a.response=null;
 });
 return replaceMapped(root,assets) as NodeJSON;
}
export async function copyCollections(db:PoolClient,s:ResourceScope,docs:IDMap,selected?:Set<string>){
 const collectionIDs:IDMap=new Map(),fieldIDs:IDMap=new Map();
 const sources=await db.query('SELECT * FROM collections WHERE "documentID"=ANY($1::text[])',[Array.from(docs.keys())]);
 if(sources.rowCount)requireGrant(s,'collections','write');
 for(const c of sources.rows){
  if(selected&&!selected.has(c.id))continue;
  const id=newResourceID();collectionIDs.set(c.id,id);
  const views=(await db.query('SELECT * FROM "collectionViews" WHERE "collectionID"=$1 ORDER BY position,id',[c.id])).rows;
  const viewIDs:IDMap=new Map(views.map(v=>[v.id,newResourceID()]));
  if(!viewIDs.has(c.activeViewID))throw new AccessError(422,'invalid_collection_view');
  await db.query('INSERT INTO collections(id,"documentID",name,"activeViewID","createdAt") VALUES($1,$2,$3,$4,now())',[id,docs.get(c.documentID),c.name,viewIDs.get(c.activeViewID)]);
  const fields=(await db.query('SELECT * FROM "collectionFields" WHERE "collectionID"=$1 ORDER BY position,id',[c.id])).rows;
  for(const f of fields){const fieldID=newResourceID();fieldIDs.set(f.id,fieldID);await db.query('INSERT INTO "collectionFields"(id,"collectionID",name,kind,"configurationJSON",position,icon) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)',[fieldID,id,f.name,f.kind,JSON.stringify(f.configurationJSON),f.position,f.icon]);}
  for(const v of views){const config=structuredClone(v.configurationJSON);config.visibleFieldIDs=(config.visibleFieldIDs??[]).map((x:string)=>fieldIDs.get(x)).filter(Boolean);config.filters=(config.filters??[]).map((f:any)=>({...f,fieldID:fieldIDs.get(f.fieldID)??f.fieldID}));config.sorts=(config.sorts??[]).map((f:any)=>({...f,fieldID:fieldIDs.get(f.fieldID)??f.fieldID}));
   config.kanbanAssignments=Object.fromEntries(Object.entries(config.kanbanAssignments??{}).filter(([k])=>docs.has(k)).map(([k,v])=>[docs.get(k),v]));
   config.kanbanEntryOrder=Object.fromEntries(Object.entries(config.kanbanEntryOrder??{}).map(([k,v])=>[k,(v as string[]).map(x=>docs.get(x)).filter(Boolean)]));
   await db.query('INSERT INTO "collectionViews"(id,"collectionID",name,kind,"configurationJSON",position) VALUES($1,$2,$3,$4,$5::jsonb,$6)',[viewIDs.get(v.id),id,v.name,v.kind,JSON.stringify(config),v.position]);
  }
 }
 for(const [oldID,newID] of docs){
  if(oldID===newID)continue;
  const membership=(await db.query('SELECT * FROM "collectionEntries" WHERE "documentID"=$1',[oldID])).rows[0];if(!membership)continue;
  requireGrant(s,'collections','write');const destination=collectionIDs.get(membership.collectionID)??membership.collectionID;
  const valid=await db.query('SELECT 1 FROM collections c JOIN documents d ON d."parentDocumentID"=c."documentID" WHERE c.id=$1 AND d.id=$2',[destination,newID]);if(!valid.rowCount)continue;
  await db.query('INSERT INTO "collectionEntries"("documentID","collectionID",position) SELECT $1,$2,coalesce(max(position),-1)+1 FROM "collectionEntries" WHERE "collectionID"=$2',[newID,destination]);
  const values=(await db.query('SELECT * FROM "collectionValues" WHERE "documentID"=$1',[oldID])).rows;
  for(const v of values)await db.query('INSERT INTO "collectionValues"("documentID","fieldID","valueJSON") VALUES($1,$2,$3::jsonb)',[newID,fieldIDs.get(v.fieldID)??v.fieldID,JSON.stringify(v.valueJSON)]);
 }
 return collectionIDs;
}
export async function cloneDocumentTree(db:PoolClient,s:ResourceScope,sourceID:string,options:{title?:string;parentID?:string|null;folderID?:string|null;templateID?:string|null;originID?:string|null;dailyNoteDate?:string;appendToID?:string;appendRevision?:string;copyAssets?:AssetCopy}={}){
 requireGrant(s,'documents','write');requireGrant(s,'blocks','write');await lockSpace(db,s);
 const source=await documentRow(db,s,sourceID);if(source.isArchived)throw new AccessError(422,'source_unavailable');
 const rows=await documentTree(db,s,sourceID),pages:IDMap=new Map(),tasks:IDMap=new Map(),occurrences:IDMap=new Map(),assetMaps=new Map<string,IDMap>();
 const allowed=options.dailyNoteDate!=null||options.templateID!=null;
 if(rows.some(r=>hasComponents(r.tipTapJSON))&&!allowed)throw new AccessError(422,'daily_note_template_only');
 const target=options.appendToID?await documentRow(db,s,options.appendToID,false,true):null;
 if(target&&(target.isArchived||String(target.revision)!==options.appendRevision))throw new AccessError(412,'stale_revision');
 for(const row of rows)for(const t of taskContexts(row.tipTapJSON)){if(!tasks.has(t.metadata.id))tasks.set(t.metadata.id,newResourceID());}
 if(tasks.size)requireGrant(s,'tasks','write');
 for(const row of rows){const managed=/^vellix-task-(page|history):(.+)$/.exec(row.id);pages.set(row.id,row.id===sourceID&&target?target.id:managed&&tasks.has(managed[2])?'vellix-task-'+managed[1]+':'+tasks.get(managed[2]):newResourceID());}
 const remaining=rows.slice(),created=new Set<string>();
 while(remaining.length){
  const i=remaining.findIndex(r=>r.id===sourceID||created.has(r.parentDocumentID));if(i<0)throw new AccessError(422,'invalid_document_tree');
  const row=remaining.splice(i,1)[0],id=pages.get(row.id)!;
  if(!(row.id===sourceID&&target)){
   const root=row.id===sourceID,parentID=root?(options.parentID===undefined?source.parentDocumentID:options.parentID):pages.get(row.parentDocumentID)??null;
   const folderID=options.folderID===undefined?source.folderID:options.folderID;
   await createDocument(db,s,{title:root?options.title??source.title+' Copy':row.title,subtitle:row.subtitle,icon:row.icon,folderID,parentDocumentID:parentID,cover:row.cover,appearanceJSON:row.appearanceJSON,cardStyleJSON:row.cardStyleJSON},{id,templateID:options.templateID??null,originID:options.originID??row.templateOriginID,dailyNoteDate:root?options.dailyNoteDate:undefined,deferContent:true});
  }created.add(row.id);
 }
 for(const row of rows){
  const paths=assetPaths(row.tipTapJSON);
  for(const x of [row.cover,row.appearanceJSON?.editorBackground?.imagePath,row.appearanceJSON?.innerPageBackground?.imagePath,row.cardStyleJSON?.background?.imagePath])if(typeof x==='string'&&x)paths.add(x);
  const count=await db.query('SELECT count(*) AS count FROM attachments WHERE "documentID"=$1',[row.id]);
  if(paths.size||BigInt(count.rows[0].count)>0n){
   requireGrant(s,'attachments','write');if(!options.copyAssets)throw new AccessError(503,'attachment_copy_service_required');
   const map=await options.copyAssets(db,s,row.id,pages.get(row.id)!,paths,'document');assetMaps.set(row.id,map);
   for(const p of paths)if(!map.has(p))throw new AccessError(409,'incomplete_attachment_copy');
  }
 }
 const collections=await copyCollections(db,s,pages);
 for(const row of rows){
  const id=pages.get(row.id)!,next=await documentRow(db,s,id,false,true),assets=assetMaps.get(row.id)??new Map<string,string>();
  let body=independentContent(row.tipTapJSON,pages,collections,tasks,occurrences,assets,options.dailyNoteDate!=null);
  if(row.id===sourceID&&target){body={...target.tipTapJSON,content:[...(target.tipTapJSON.content??[]),...(body.content??[])]};}
  else await db.query('UPDATE documents SET cover=$2,"appearanceJSON"=$3::jsonb,"cardStyleJSON"=$4::jsonb WHERE id=$1',[id,replaceMapped(row.cover,assets),row.appearanceJSON==null?null:JSON.stringify(replaceMapped(row.appearanceJSON,assets)),row.cardStyleJSON==null?null:JSON.stringify(replaceMapped(row.cardStyleJSON,assets))]);
  await persistContent(db,s,next,body);
  if(!(row.id===sourceID&&target))await db.query('UPDATE documents SET revision=1 WHERE id=$1',[id]);
 }
 return {id:pages.get(sourceID),documentIDs:Object.fromEntries(pages)};
}
