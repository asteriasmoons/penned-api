import {newResourceID} from './sync-identities.js';
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {requireGrant,lockSpace,documentRow,cleanTitle,assertRevision,type ResourceScope} from './resource-scope.js';
import {cloneDocumentTree,independentContent,assetPaths,type AssetCopy} from './resource-clone.js';
import {createDocument,documentTree,persistContent,trashDocument} from './resource-documents.js';
import {hasComponents,emptyContent,walk} from './resource-content.js';
import type {NodeJSON} from './editor/blocks.js';
export async function templateRow(db:PoolClient,s:ResourceScope,id:string){
 const r=await db.query('SELECT * FROM templates WHERE id=$1 AND "spaceID"=$2',[id,s.spaceID]);if(!r.rowCount)throw new AccessError(404,'template_not_found');return r.rows[0];
}
export async function listTemplates(db:PoolClient,s:ResourceScope){
 requireGrant(s,'templates','read');return (await db.query('SELECT id,title,"templateDescription",icon,category,"isBuiltIn","rootDocumentID","updatedAt" FROM templates WHERE "spaceID"=$1 ORDER BY title,id',[s.spaceID])).rows;
}
export async function createTemplate(db:PoolClient,s:ResourceScope,input:{title:string;description?:string;category?:string;icon?:string|null}){
 requireGrant(s,'templates','write');requireGrant(s,'documents','write');await lockSpace(db,s);
 const id=newResourceID(),rootID=newResourceID(),title=cleanTitle(input.title,'Untitled Template');
 await db.query('INSERT INTO templates(id,"spaceID",title,"templateDescription",icon,"tipTapJSON",category,"isBuiltIn","createdAt","updatedAt","rootDocumentID") VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,false,now(),now(),$8)',[id,s.spaceID,title,input.description??'',input.icon??null,JSON.stringify(emptyContent()),input.category??'My Templates',rootID]);
 await createDocument(db,s,{title,icon:input.icon},{id:rootID,templateID:id});
 return {id,rootDocumentID:rootID};
}
export async function updateTemplate(db:PoolClient,s:ResourceScope,id:string,input:{title?:string;description?:string;category?:string}){
 requireGrant(s,'templates','write');await lockSpace(db,s);const t=await templateRow(db,s,id);if(t.isBuiltIn)throw new AccessError(403,'immutable_template');
 await db.query('UPDATE templates SET title=coalesce($2,title),"templateDescription"=coalesce($3,"templateDescription"),category=coalesce($4,category),"updatedAt"=now() WHERE id=$1',[id,input.title===undefined?null:cleanTitle(input.title,'Untitled Template'),input.description??null,input.category??null]);
 if(t.rootDocumentID&&input.title!==undefined){requireGrant(s,'documents','write');await documentRow(db,s,t.rootDocumentID);await db.query('UPDATE documents SET title=$2,revision=revision+1,"updatedAt"=now() WHERE id=$1',[t.rootDocumentID,cleanTitle(input.title,'Untitled Template')]);}
 return {id};
}
export async function templateHasComponents(db:PoolClient,s:ResourceScope,id:string){
 const t=await templateRow(db,s,id);
 if(t.rootDocumentID){const pages=await documentTree(db,s,t.rootDocumentID);return pages.some(d=>hasComponents(d.tipTapJSON));}
 if(hasComponents(t.tipTapJSON))return true;
 const roots=new Set<string>();walk(t.tipTapJSON as NodeJSON,n=>{if(n.type==='pageReference'&&typeof n.attrs?.documentID==='string'&&n.attrs.documentID)roots.add(n.attrs.documentID);});
 for(const root of roots)if((await documentTree(db,s,root)).some(d=>hasComponents(d.tipTapJSON)))return true;
 return false;
}
export async function materializeTemplate(db:PoolClient,s:ResourceScope,t:any,copyAssets?:AssetCopy){
 if(t.rootDocumentID){const row=await documentRow(db,s,t.rootDocumentID);if(row.isArchived||row.templateID!==t.id&&row.templateID!==null)throw new AccessError(422,'template_unavailable');return row.id as string;}
 requireGrant(s,'templates','write');
 const source=t.tipTapJSON as NodeJSON,roots=new Set<string>();
 walk(source,n=>{if(n.type==='pageReference'&&typeof n.attrs?.documentID==='string'&&n.attrs.documentID)roots.add(n.attrs.documentID);});
 const root=await createDocument(db,s,{title:t.title,icon:t.icon},{templateID:t.id,deferContent:true});
 const pages=new Map<string,string>();
 for(const id of roots){const copy=await cloneDocumentTree(db,s,id,{parentID:root.id,folderID:null,templateID:t.id,copyAssets});for(const [old,next] of Object.entries(copy.documentIDs))pages.set(old,next);}
 const paths=assetPaths(source);
 let assets=new Map<string,string>();
 if(paths.size){requireGrant(s,'attachments','write');if(!copyAssets)throw new AccessError(503,'attachment_copy_service_required');assets=await copyAssets(db,s,t.id,root.id,paths,'template');for(const path of paths)if(!assets.has(path))throw new AccessError(409,'incomplete_attachment_copy');}
 const content=independentContent(source,pages,new Map(),new Map(),new Map(),assets);
 await persistContent(db,s,root,content);
 await db.query('UPDATE templates SET "rootDocumentID"=$2,"updatedAt"=now() WHERE id=$1',[t.id,root.id]);return root.id as string;
}
export async function instantiateTemplate(db:PoolClient,s:ResourceScope,id:string,input:{title?:string;parentID?:string|null;folderID?:string|null;appendToID?:string;appendRevision?:string},copyAssets?:AssetCopy){
 requireGrant(s,'templates','read');requireGrant(s,'documents','write');await lockSpace(db,s);
 const t=await templateRow(db,s,id);if(await templateHasComponents(db,s,id))throw new AccessError(422,'daily_note_template_only');
 if(input.parentID){const parent=await documentRow(db,s,input.parentID);if(parent.templateID||parent.isArchived)throw new AccessError(422,'template_destination_unavailable');}
 const root=await materializeTemplate(db,s,t,copyAssets);
 return cloneDocumentTree(db,s,root,{title:input.title??t.title,parentID:input.parentID??null,folderID:input.folderID??null,originID:id,appendToID:input.appendToID,appendRevision:input.appendRevision,copyAssets});
}
export async function deleteTemplate(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'templates','write');await lockSpace(db,s);const t=await templateRow(db,s,id);if(t.isBuiltIn)throw new AccessError(403,'immutable_template');
 if(t.rootDocumentID){requireGrant(s,'documents','write');const root=await documentRow(db,s,t.rootDocumentID,true);if(!root.isTrashed)await trashDocument(db,s,root.id,String(root.revision));}
 await db.query('UPDATE "dailyNoteSettings" SET "templateID"=NULL WHERE "templateID"=$1',[id]);
 await db.query('UPDATE documents SET "templateID"=NULL,"updatedAt"=now(),revision=revision+1 WHERE "templateID"=$1',[id]);
 await db.query('UPDATE documents SET "templateOriginID"=NULL WHERE "templateOriginID"=$1',[id]);
 await db.query('DELETE FROM templates WHERE id=$1',[id]);return {id,deleted:true};
}
export function civilDate(date:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date.startsWith('0000'))throw new AccessError(422,'invalid_civil_date');
 const parsed=new Date(date+'T12:00:00Z');if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date)throw new AccessError(422,'invalid_civil_date');return date;
}
export async function dailyNoteSettings(db:PoolClient,s:ResourceScope){
 requireGrant(s,'daily_notes','read');return (await db.query('SELECT "spaceID","templateID" FROM "dailyNoteSettings" WHERE "spaceID"=$1',[s.spaceID])).rows[0]??{spaceID:s.spaceID,templateID:null};
}
export async function setDailyNoteTemplate(db:PoolClient,s:ResourceScope,id:string|null){
 requireGrant(s,'daily_notes','write');await lockSpace(db,s);
 if(id){requireGrant(s,'templates','read');const t=await templateRow(db,s,id);if(t.rootDocumentID){const d=await documentRow(db,s,t.rootDocumentID);if(d.isArchived||d.templateID!==id)throw new AccessError(422,'template_unavailable');}}
 await db.query('INSERT INTO "dailyNoteSettings"("spaceID","templateID") VALUES($1,$2) ON CONFLICT("spaceID") DO UPDATE SET "templateID"=EXCLUDED."templateID"',[s.spaceID,id]);return {spaceID:s.spaceID,templateID:id};
}
export async function listDailyNotes(db:PoolClient,s:ResourceScope,start:string,end:string){
 requireGrant(s,'daily_notes','read');civilDate(start);civilDate(end);if(start>end)throw new AccessError(422,'invalid_date_range');
 return (await db.query('SELECT id,title,"dailyNoteDate",revision,"createdAt","updatedAt" FROM documents WHERE "spaceID"=$1 AND "dailyNoteDate" BETWEEN $2 AND $3 AND NOT "isTrashed" AND NOT "isArchived" ORDER BY "dailyNoteDate"',[s.spaceID,start,end])).rows;
}
export async function createOrFindDailyNote(db:PoolClient,s:ResourceScope,day:string,copyAssets?:AssetCopy){
 requireGrant(s,'daily_notes','write');requireGrant(s,'documents','write');civilDate(day);await lockSpace(db,s);
 const existing=await db.query('SELECT id,revision,"dailyNoteDate" FROM documents WHERE "spaceID"=$1 AND "dailyNoteDate"=$2 AND NOT "isTrashed"',[s.spaceID,day]);if(existing.rowCount)return {...existing.rows[0],created:false};
 const settings=await db.query('SELECT "templateID" FROM "dailyNoteSettings" WHERE "spaceID"=$1',[s.spaceID]);const id=settings.rows[0]?.templateID;if(!id)throw new AccessError(409,'choose_daily_note_template');
 const t=await templateRow(db,s,id);const root=await materializeTemplate(db,s,t,copyAssets);
 const copy=await cloneDocumentTree(db,s,root,{title:day.slice(5)+'-'+day.slice(0,4),parentID:null,folderID:null,originID:id,dailyNoteDate:day,copyAssets});
 return {id:copy.id,dailyNoteDate:day,created:true};
}
