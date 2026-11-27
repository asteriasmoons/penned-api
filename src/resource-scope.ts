import type { PoolClient } from 'pg';
import { AccessError } from './auth/authorization.js';
export type ResourceScope={spaceID:string;libraryID:string;permissions?:Readonly<Record<string,string>>};
export function permitted(scope:ResourceScope,category:string,action:'read'|'write'){const g=scope.permissions?.[category];return g===action||g==='read_write';}
export function requireGrant(scope:ResourceScope,category:string,action:'read'|'write'){if(!permitted(scope,category,action))throw new AccessError(403,'insufficient_permission');}
export async function lockSpace(db:PoolClient,scope:ResourceScope){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+scope.libraryID]);
 const result=await db.query('SELECT s.id FROM spaces s JOIN libraries l ON l.id=s."libraryID" WHERE s.id=$1 AND l.id=$2 AND NOT s."isArchived" FOR SHARE OF s',[scope.spaceID,scope.libraryID]);
 if(!result.rowCount)throw new AccessError(404,'space_not_found');
}
export async function documentRow(db:PoolClient,scope:ResourceScope,id:string,includeTrashed=false,lock=false){
 const result=await db.query('SELECT d.* FROM documents d JOIN spaces s ON s.id=d."spaceID" WHERE d.id=$1 AND d."spaceID"=$2 AND s."libraryID"=$3 AND NOT s."isArchived" AND ($4 OR NOT d."isTrashed")'+(lock?' FOR UPDATE OF d':''),[id,scope.spaceID,scope.libraryID,includeTrashed]);
 if(!result.rowCount)throw new AccessError(404,'document_not_found');return result.rows[0];
}
export async function folderRow(db:PoolClient,scope:ResourceScope,id:string){
 const result=await db.query('SELECT f.* FROM folders f JOIN spaces s ON s.id=f."spaceID" WHERE f.id=$1 AND f."spaceID"=$2 AND s."libraryID"=$3 AND NOT s."isArchived"',[id,scope.spaceID,scope.libraryID]);
 if(!result.rowCount)throw new AccessError(404,'folder_not_found');return result.rows[0];
}
export function assertRevision(row:{revision:string|number},expected:string){if(String(row.revision)!==expected)throw new AccessError(412,'stale_revision');}
export function cleanTitle(value:string|undefined,fallback='Untitled'){return value?.trim()||fallback;}
