import {newResourceID} from './sync-identities.js';
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {documentRow,lockSpace,assertRevision,requireGrant,type ResourceScope} from './resource-scope.js';
import {persistContent} from './resource-documents.js';
type Reason='automatic'|'manual'|'beforeDestructiveReplacement'|'beforeMigration'|'recovery';
export async function createSnapshot(db:PoolClient,s:ResourceScope,documentID:string,reason:Reason,internalID?:string){
 const row=await documentRow(db,s,documentID,true);const id=internalID??newResourceID();
 await db.query('INSERT INTO "documentSnapshots"(id,"documentID","tipTapJSON","createdAt",revision,reason,"isAutomatic") VALUES($1,$2,$3::jsonb,now(),$4,$5,$6)',[id,documentID,JSON.stringify(row.tipTapJSON),row.revision,reason,reason==='automatic']);
 if(reason==='automatic')await db.query('DELETE FROM "documentSnapshots" WHERE id IN (SELECT id FROM "documentSnapshots" WHERE "documentID"=$1 AND "isAutomatic" ORDER BY "createdAt" DESC,id OFFSET 20)',[documentID]);
 return {id,documentID,revision:String(row.revision)};
}
export async function history(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'documents','read');await documentRow(db,s,id,true);
 return (await db.query('SELECT id,"documentID","createdAt",revision,reason,"isAutomatic" FROM "documentSnapshots" WHERE "documentID"=$1 ORDER BY "createdAt" DESC,id',[id])).rows;
}
export async function readSnapshot(db:PoolClient,s:ResourceScope,id:string,snapshotID:string){
 requireGrant(s,'documents','read');requireGrant(s,'blocks','read');await documentRow(db,s,id,true);
 const r=await db.query('SELECT * FROM "documentSnapshots" WHERE id=$1 AND "documentID"=$2',[snapshotID,id]);if(!r.rowCount)throw new AccessError(404,'snapshot_not_found');return r.rows[0];
}
export async function restoreSnapshot(db:PoolClient,s:ResourceScope,id:string,snapshotID:string,revision:string){
 requireGrant(s,'documents','write');requireGrant(s,'blocks','write');await lockSpace(db,s);const row=await documentRow(db,s,id,false,true);assertRevision(row,revision);
 const r=await db.query('SELECT * FROM "documentSnapshots" WHERE id=$1 AND "documentID"=$2',[snapshotID,id]);if(!r.rowCount)throw new AccessError(404,'snapshot_not_found');
 await createSnapshot(db,s,id,'recovery');const next=await persistContent(db,s,row,r.rows[0].tipTapJSON);
 const max=await db.query('SELECT max(revision) AS revision FROM "documentSnapshots" WHERE "documentID"=$1',[id]);
 if(BigInt(max.rows[0].revision??0)>=BigInt(next.revision)){
  return (await db.query('UPDATE documents SET revision=$2 WHERE id=$1 RETURNING id,revision,"updatedAt"',[id,(BigInt(max.rows[0].revision)+1n).toString()])).rows[0];
 }
 return next;
}
