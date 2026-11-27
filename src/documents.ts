import type { PoolClient } from 'pg';
import { AccessError } from './auth/authorization.js';
export type Scope={spaceID:string;libraryID:string};
export async function getDocument(db:PoolClient,scope:Scope,id:string){
 const result=await db.query(`SELECT d.id,d.title,d.subtitle,d."tipTapJSON",d.revision,d."updatedAt",d."parentDocumentID",d."folderID" FROM documents d JOIN spaces s ON s.id=d."spaceID" WHERE d.id=$1 AND d."spaceID"=$2 AND s."libraryID"=$3 AND NOT d."isTrashed"`,[id,scope.spaceID,scope.libraryID]);
 if(!result.rowCount)throw new AccessError(404,'resource_not_found');return result.rows[0];
}
export async function lockDocumentRevision(db:PoolClient,scope:Scope,id:string,revision:string){
 const result=await db.query(`SELECT d.id,d.revision FROM documents d JOIN spaces s ON s.id=d."spaceID" WHERE d.id=$1 AND d."spaceID"=$2 AND s."libraryID"=$3 AND NOT d."isTrashed" FOR UPDATE OF d`,[id,scope.spaceID,scope.libraryID]);
 if(!result.rowCount)throw new AccessError(404,'resource_not_found');
 if(String(result.rows[0].revision)!==revision)throw new AccessError(412,'stale_revision');
 return result.rows[0];
}
