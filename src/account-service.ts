import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { sha256, type VerifiedIdentity } from './account-identity.js';
import { AccessError } from './auth/authorization.js';

const secret=(prefix:string)=>prefix+randomBytes(32).toString('base64url');
export type AccountScope={ownerKey:string;libraryID:string;deviceID:string;sessionID:string};
export type DeviceInput={name?:string;platform:string};
export async function accountLogin(db:PoolClient, identity:VerifiedIdentity, device:DeviceInput, recover=false) {
 const owner=identity.ownerKey, library='account-'+sha256(owner);
 // Serialize identity creation and recovery. Native library IDs remain unchanged.
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[owner]);
 const existing=await db.query('SELECT owner_key,status,purge_after FROM accounts WHERE owner_key=$1 FOR UPDATE',[owner]);
 if(!existing.rowCount) {
  if(recover) throw new AccessError(404,'account_not_found');
  const inserted=await db.query('INSERT INTO libraries(id,"ownerKey","syncEnabled","createdAt") VALUES($1,$2,true,now()) ON CONFLICT(id) DO NOTHING RETURNING id',[library,owner]);
  await db.query('INSERT INTO accounts(owner_key,email,purchase_token) VALUES($1,$2,$3)',[owner,identity.email,randomUUID()]);
  await db.query('INSERT INTO account_identities(provider,issuer,subject,owner_key) VALUES($1,$2,$3,$4)',[identity.provider,identity.issuer,identity.subject,owner]);
  await db.query('INSERT INTO storage_allowances(owner_key) VALUES($1)',[owner]);
  if(inserted.rowCount) {
   const space=randomUUID();
   await db.query('INSERT INTO spaces(id,"libraryID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',[space,library,'Personal']);
   await db.query('INSERT INTO "librarySpaceDefaults"("libraryID","spaceID") VALUES($1,$2)',[library,space]);
  }
 } else {
  const match=await db.query('SELECT 1 FROM account_identities WHERE owner_key=$1 AND provider=$2 AND issuer=$3 AND subject=$4',[owner,identity.provider,identity.issuer,identity.subject]);
  if(!match.rowCount) throw new AccessError(401,'identity_mismatch');
  const state=existing.rows[0];
  if(state.status==='deleting') {
   if(!recover||new Date(state.purge_after)<=new Date()) throw new AccessError(409,'account_pending_deletion');
   await db.query("UPDATE accounts SET status='active',deletion_requested_at=NULL,purge_after=NULL,updated_at=now() WHERE owner_key=$1",[owner]);
  } else if(state.status!=='active'||recover) throw new AccessError(409,'account_unavailable');
  if(identity.email!==null) await db.query('UPDATE accounts SET email=$2,updated_at=now() WHERE owner_key=$1',[owner,identity.email]);
 }
 const deviceID=randomUUID(), sessionID=randomUUID(), accessToken=secret('pna_'), refreshToken=secret('pnr_');
 await db.query('INSERT INTO devices(id,owner_key,name,platform,last_seen_at) VALUES($1,$2,$3,$4,now())',[deviceID,owner,device.name??null,device.platform]);
 const result=await db.query("INSERT INTO account_sessions(id,owner_key,device_id,token_digest,refresh_digest,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '15 minutes') RETURNING expires_at",[sessionID,owner,deviceID,sha256(accessToken),sha256(refreshToken)]);
 return {accessToken,refreshToken,expiresAt:result.rows[0].expires_at,deviceID,libraryID:library};
}
export async function requireAccount(db:PoolClient, authorization:string|undefined):Promise<AccountScope> {
 const match=/^Bearer (pna_[A-Za-z0-9_-]{43})$/.exec(authorization??'');
 if(!match) throw new AccessError(401,'invalid_session');
 const result=await db.query(`SELECT a.owner_key AS "ownerKey",l.id AS "libraryID",d.id AS "deviceID",s.id AS "sessionID"
 FROM account_sessions s JOIN accounts a ON a.owner_key=s.owner_key JOIN devices d ON d.id=s.device_id AND d.owner_key=a.owner_key
 JOIN libraries l ON l."ownerKey"=a.owner_key WHERE s.token_digest=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.created_at>now()-interval '90 days'
 AND d.revoked_at IS NULL AND a.status='active' FOR UPDATE OF a FOR SHARE OF d,s,l`,[sha256(match[1])]);
 if(!result.rowCount) throw new AccessError(401,'invalid_session');
 return result.rows[0] as AccountScope;
}
export async function renewSession(db:PoolClient, refreshToken:string) {
 if(!/^pnr_[A-Za-z0-9_-]{43}$/.test(refreshToken)) throw new AccessError(401,'invalid_session');
 const result=await db.query(`SELECT s.id,d.id AS device_id FROM account_sessions s JOIN accounts a ON a.owner_key=s.owner_key
 JOIN devices d ON d.id=s.device_id AND d.owner_key=a.owner_key WHERE s.refresh_digest=$1 AND s.revoked_at IS NULL AND s.created_at>now()-interval '90 days'
 AND d.revoked_at IS NULL AND a.status='active' FOR UPDATE OF a,s FOR SHARE OF d`,[sha256(refreshToken)]);
 if(!result.rowCount) throw new AccessError(401,'invalid_session');
 const accessToken=secret('pna_'), row=result.rows[0];
 const next=await db.query("UPDATE account_sessions SET token_digest=$2,expires_at=least(now()+interval '15 minutes',created_at+interval '90 days') WHERE id=$1 RETURNING expires_at",[row.id,sha256(accessToken)]);
 await db.query('UPDATE devices SET last_seen_at=now() WHERE id=$1',[row.device_id]);
 return {accessToken,expiresAt:next.rows[0].expires_at};
}
export async function profile(db:PoolClient, scope:AccountScope) {
 const a=await db.query('SELECT owner_key AS "accountID",display_name AS "displayName",email,avatar_object_key AS "avatarObjectKey",preferences,created_at AS "createdAt",purchase_token AS "purchaseToken" FROM accounts WHERE owner_key=$1',[scope.ownerKey]);
 const identities=await db.query('SELECT provider FROM account_identities WHERE owner_key=$1',[scope.ownerKey]);
 const entitlements=await db.query('SELECT entitlement,expires_at AS "expiresAt" FROM account_entitlements WHERE owner_key=$1 AND (expires_at IS NULL OR expires_at>now())',[scope.ownerKey]);
 const allowances=await db.query('SELECT attachment_bytes AS "attachmentBytes",snapshot_count AS "snapshotCount" FROM storage_allowances WHERE owner_key=$1',[scope.ownerKey]);
 return {...a.rows[0],identity:identities.rows[0],entitlements:entitlements.rows,storageAllowances:allowances.rows[0]??null,devices:await listDevices(db,scope)};
}
export async function updateProfile(db:PoolClient, scope:AccountScope, input:{displayName?:string|null;preferences?:Record<string,unknown>;avatarObjectKey?:string|null}) {
 if(input.avatarObjectKey!=null) {
  const asset=await db.query("SELECT 1 FROM storage_objects WHERE library_id=$1 AND object_key=$2 AND state='ready' AND content_type LIKE 'image/%'",[scope.libraryID,input.avatarObjectKey]);
  if(!asset.rowCount) throw new AccessError(404,'avatar_not_found');
 }
 await db.query('UPDATE accounts SET display_name=CASE WHEN $2 THEN $3 ELSE display_name END, preferences=CASE WHEN $4 THEN $5::jsonb ELSE preferences END, avatar_object_key=CASE WHEN $6 THEN $7 ELSE avatar_object_key END,updated_at=now() WHERE owner_key=$1',[scope.ownerKey,'displayName' in input,input.displayName??null,'preferences' in input,JSON.stringify(input.preferences??{}),'avatarObjectKey' in input,input.avatarObjectKey??null]);
 return profile(db,scope);
}
export async function listDevices(db:PoolClient,scope:AccountScope) {
 const result=await db.query('SELECT id,name,platform,created_at AS "createdAt",last_seen_at AS "lastSeenAt",revoked_at AS "revokedAt" FROM devices WHERE owner_key=$1 ORDER BY created_at,id',[scope.ownerKey]);
 return result.rows.map(row=>({...row,current:row.id===scope.deviceID}));
}
export async function revokeDevice(db:PoolClient,scope:AccountScope,deviceID:string) {
 const result=await db.query('UPDATE devices SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1 AND owner_key=$2 RETURNING id',[deviceID,scope.ownerKey]);
 if(!result.rowCount) throw new AccessError(404,'device_not_found');
 await db.query('UPDATE account_sessions SET revoked_at=coalesce(revoked_at,now()) WHERE device_id=$1 AND owner_key=$2',[deviceID,scope.ownerKey]);
}
export async function deactivateAccount(db:PoolClient,scope:AccountScope) {
 const result=await db.query("UPDATE accounts SET status='deleting',deletion_requested_at=now(),purge_after=now()+interval '30 days',updated_at=now() WHERE owner_key=$1 AND status='active' RETURNING purge_after",[scope.ownerKey]);
 if(!result.rowCount) throw new AccessError(409,'account_unavailable');
 await db.query('UPDATE account_sessions SET revoked_at=coalesce(revoked_at,now()) WHERE owner_key=$1',[scope.ownerKey]);
 await db.query('UPDATE devices SET revoked_at=coalesce(revoked_at,now()) WHERE owner_key=$1',[scope.ownerKey]);
 await db.query('UPDATE api_connections SET revoked_at=coalesce(revoked_at,now()) WHERE "ownerKey"=$1',[scope.ownerKey]);
 return {purgeAfter:result.rows[0].purge_after};
}
