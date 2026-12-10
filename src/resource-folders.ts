import {newResourceID} from './sync-identities.js';
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {folderRow,lockSpace,requireGrant,cleanTitle,permitted,type ResourceScope} from './resource-scope.js';
const publicFolderColumns='id,"spaceID","parentFolderID",title,icon,"iconColorHex","createdAt","updatedAt","sortOrder"';
export async function listFolders(db:PoolClient,s:ResourceScope){
 requireGrant(s,'folders','read');return (await db.query('SELECT '+publicFolderColumns+' FROM folders WHERE "spaceID"=$1 ORDER BY "sortOrder",id',[s.spaceID])).rows;
}
export async function folderChildren(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'folders','read');await folderRow(db,s,id);
 const folders=(await db.query('SELECT '+publicFolderColumns+' FROM folders WHERE "spaceID"=$1 AND "parentFolderID"=$2 ORDER BY "sortOrder",id',[s.spaceID,id])).rows;
 const documents=permitted(s,'documents','read')?(await db.query('SELECT id,title,subtitle,revision FROM documents WHERE "spaceID"=$1 AND "folderID"=$2 AND "parentDocumentID" IS NULL AND NOT "isTrashed" AND NOT "isArchived" AND "templateID" IS NULL ORDER BY "sortOrder",id',[s.spaceID,id])).rows:[];
 return {folders,documents};
}
export async function createFolder(db:PoolClient,s:ResourceScope,input:{title:string;parentFolderID?:string|null;icon?:string|null;iconColorHex?:string|null}){
 requireGrant(s,'folders','write');await lockSpace(db,s);if(input.parentFolderID)await folderRow(db,s,input.parentFolderID);
 return (await db.query('INSERT INTO folders(id,"spaceID","parentFolderID",title,icon,"iconColorHex","createdAt","updatedAt") VALUES($1,$2,$3,$4,$5,$6,now(),now()) RETURNING id',[newResourceID(),s.spaceID,input.parentFolderID??null,cleanTitle(input.title,'Untitled Folder'),input.icon??null,input.iconColorHex??null])).rows[0];
}
export async function updateFolder(db:PoolClient,s:ResourceScope,id:string,input:{title?:string;icon?:string|null;iconColorHex?:string|null}){
 requireGrant(s,'folders','write');await lockSpace(db,s);await folderRow(db,s,id);
 return (await db.query('UPDATE folders SET title=coalesce($2,title),icon=CASE WHEN $3 THEN $4 ELSE icon END,"iconColorHex"=CASE WHEN $5 THEN $6 ELSE "iconColorHex" END,"updatedAt"=now() WHERE id=$1 RETURNING id',[id,input.title===undefined?null:cleanTitle(input.title,'Untitled Folder'),'icon'in input,input.icon??null,'iconColorHex'in input,input.iconColorHex??null])).rows[0];
}
export async function moveFolder(db:PoolClient,s:ResourceScope,id:string,parentID:string|null){
 requireGrant(s,'folders','write');await lockSpace(db,s);await folderRow(db,s,id);if(parentID){
  await folderRow(db,s,parentID);const r=await db.query('WITH RECURSIVE tree(id) AS (SELECT id FROM folders WHERE id=$1 AND "spaceID"=$2 UNION SELECT f.id FROM folders f JOIN tree t ON f."parentFolderID"=t.id WHERE f."spaceID"=$2) SELECT 1 FROM tree WHERE id=$3',[id,s.spaceID,parentID]);
  if(r.rowCount)throw new AccessError(422,'cyclic_folder_move');
 }
 await db.query('UPDATE folders SET "parentFolderID"=$2,"updatedAt"=now() WHERE id=$1',[id,parentID]);return {id};
}
export async function deleteFolder(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'folders','write');await lockSpace(db,s);const row=await folderRow(db,s,id);
 if((await db.query('SELECT 1 FROM documents WHERE "spaceID"=$1 AND "folderID"=$2 LIMIT 1',[s.spaceID,id])).rowCount)requireGrant(s,'documents','write');
 await db.query('UPDATE folders SET "parentFolderID"=$3,"updatedAt"=now() WHERE "spaceID"=$1 AND "parentFolderID"=$2',[s.spaceID,id,row.parentFolderID]);
 await db.query('UPDATE documents SET "folderID"=$3,"updatedAt"=now(),revision=revision+1 WHERE "spaceID"=$1 AND "folderID"=$2',[s.spaceID,id,row.parentFolderID]);
 await db.query('DELETE FROM folders WHERE id=$1 AND "spaceID"=$2',[id,s.spaceID]);return {id,deleted:true};
}
