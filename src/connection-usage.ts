import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction } from './database.js';
import { AccessError } from './auth/authorization.js';
type Admission={keyID:string;day:string;allowed:boolean;retryAfter:number};
export async function admitRequest(db:PoolClient,authorization:string|undefined,connectionID?:string):Promise<Admission> {
 const match=/^Bearer (pnd_[A-Za-z0-9_-]{43})$/.exec(authorization??'');
 if(!match)throw new AccessError(401,'invalid_key');
 const digest=createHash('sha256').update(match[1]).digest('hex');
 return admitCredential(db,digest,false,connectionID);
}
// Internal only: a verified documentation session supplies its selected key.
export async function admitDocumentationKey(db:PoolClient,keyID:string):Promise<Admission>{
 return admitCredential(db,keyID,true);
}
async function admitCredential(db:PoolClient,credential:string,byID:boolean,connectionID?:string):Promise<Admission>{
 const result=await db.query(`SELECT k.id AS key_id,a.owner_key,lim.requests_per_minute
 FROM api_keys k JOIN api_connections c ON c.id=k.connection_id JOIN spaces s ON s.id=c."spaceID"
 JOIN libraries l ON l.id=s."libraryID" JOIN accounts a ON a.owner_key=l."ownerKey"
 LEFT JOIN api_account_limits lim ON lim.owner_key=a.owner_key
 WHERE k.${byID?'id':'digest'}=$1 AND k.revoked_at IS NULL AND c.revoked_at IS NULL AND a.status='active'
 AND ($2::text IS NULL OR c.id::text=$2) AND c."ownerKey"=a.owner_key AND NOT s."isArchived" FOR UPDATE OF a,k`,[credential,connectionID??null]);
 if(!result.rowCount)throw new AccessError(401,'invalid_key');
 const row=result.rows[0];
 const clock=await db.query("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day,date_trunc('minute',clock_timestamp()) AS window_start");
 const {day,window_start}=clock.rows[0];
 let allowed=true;
 if(row.requests_per_minute!=null) {
  const count=await db.query('SELECT admitted FROM api_rate_windows WHERE owner_key=$1 AND window_start=$2',[row.owner_key,window_start]);
  allowed=BigInt(count.rows[0]?.admitted??0)<BigInt(row.requests_per_minute);
  if(allowed)await db.query('INSERT INTO api_rate_windows(owner_key,window_start,admitted) VALUES($1,$2,1) ON CONFLICT(owner_key,window_start) DO UPDATE SET admitted=api_rate_windows.admitted+1',[row.owner_key,window_start]);
 }
 await db.query('UPDATE api_keys SET last_used_at=now() WHERE id=$1',[row.key_id]);
 await db.query('INSERT INTO api_key_usage_daily(key_id,day,total) VALUES($1,$2,1) ON CONFLICT(key_id,day) DO UPDATE SET total=api_key_usage_daily.total+1',[row.key_id,day]);
 return {keyID:row.key_id,day,allowed,retryAfter:60};
}
export async function finishRequest(admission:Admission,success:boolean,runTransaction:typeof transaction=transaction) {
 await runTransaction(async db=>{
  await db.query('UPDATE api_key_usage_daily SET successful=successful+$3,failed=failed+$4 WHERE key_id=$1 AND day=$2',[admission.keyID,admission.day,success?1:0,success?0:1]);
 });
}
