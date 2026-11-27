import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AccessError, issueSecret } from './auth/authorization.js';
import type { AccountScope } from './account-service.js';
import { confirmedGrants } from './connection-permissions.js';

async function ownedSpace(db:PoolClient,scope:AccountScope,id:string,active=true) {
 const row=await db.query('SELECT id FROM spaces WHERE id=$1 AND "libraryID"=$2 AND ($3=false OR NOT "isArchived") FOR SHARE',[id,scope.libraryID,active]);
 if(!row.rowCount) throw new AccessError(404,'space_not_found');
}
async function ownedConnection(db:PoolClient,scope:AccountScope,id:string,active=true) {
 const row=await db.query(`SELECT c.id FROM api_connections c JOIN spaces s ON s.id=c."spaceID"
 WHERE c.id=$1 AND c."ownerKey"=$2 AND s."libraryID"=$3 AND ($4=false OR (c.revoked_at IS NULL AND NOT s."isArchived")) FOR UPDATE OF c`,[id,scope.ownerKey,scope.libraryID,active]);
 if(!row.rowCount) throw new AccessError(404,'connection_not_found');
}
async function ownedKey(db:PoolClient,scope:AccountScope,connectionID:string,keyID:string,active=true) {
 await ownedConnection(db,scope,connectionID,active);
 const row=await db.query('SELECT id FROM api_keys WHERE id=$1 AND connection_id=$2 AND ($3=false OR revoked_at IS NULL) FOR UPDATE',[keyID,connectionID,active]);
 if(!row.rowCount) throw new AccessError(404,'key_not_found');
}
async function enforceCount(db:PoolClient,scope:AccountScope,kind:'connection'|'key',parent:string) {
 // Native requireAccount locks the account row for the entire management transaction.
 const limits=await db.query('SELECT connections_per_space,keys_per_connection FROM api_account_limits WHERE owner_key=$1',[scope.ownerKey]);
 const limit=kind==='connection'?limits.rows[0]?.connections_per_space:limits.rows[0]?.keys_per_connection;
 if(limit==null)return;
 const count=kind==='connection'?await db.query('SELECT count(*) AS count FROM api_connections WHERE "spaceID"=$1 AND revoked_at IS NULL',[parent]):await db.query('SELECT count(*) AS count FROM api_keys WHERE connection_id=$1 AND revoked_at IS NULL',[parent]);
 if(BigInt(count.rows[0].count)>=BigInt(limit))throw new AccessError(409,'integration_limit_reached');
}
export async function listConnections(db:PoolClient,scope:AccountScope,spaceID:string) {
 await ownedSpace(db,scope,spaceID,false);
 return (await db.query('SELECT id,"spaceID",name,description,created_at,revoked_at FROM api_connections WHERE "spaceID"=$1 AND "ownerKey"=$2 ORDER BY created_at,id',[spaceID,scope.ownerKey])).rows;
}
export async function createConnection(db:PoolClient,scope:AccountScope,spaceID:string,input:{name:string;description?:string|null}) {
 await ownedSpace(db,scope,spaceID);await enforceCount(db,scope,'connection',spaceID);
 return (await db.query('INSERT INTO api_connections(id,"spaceID","ownerKey",name,description) VALUES($1,$2,$3,$4,$5) RETURNING id,"spaceID",name,description,created_at',[randomUUID(),spaceID,scope.ownerKey,input.name,input.description??null])).rows[0];
}
export async function updateConnection(db:PoolClient,scope:AccountScope,id:string,input:{name?:string;description?:string|null}) {
 await ownedConnection(db,scope,id);
 return (await db.query('UPDATE api_connections SET name=coalesce($2,name),description=CASE WHEN $3 THEN $4 ELSE description END WHERE id=$1 RETURNING id,"spaceID",name,description,created_at',[id,input.name??null,'description' in input,input.description??null])).rows[0];
}
export async function revokeConnection(db:PoolClient,scope:AccountScope,id:string) {
 await ownedConnection(db,scope,id,false);
 await db.query('UPDATE api_connections SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1',[id]);
 await db.query('UPDATE api_keys SET revoked_at=coalesce(revoked_at,now()) WHERE connection_id=$1',[id]);
 return {id,revoked:true};
}
export async function listKeys(db:PoolClient,scope:AccountScope,connectionID:string) {
 await ownedConnection(db,scope,connectionID,false);
 return (await db.query(`SELECT k.id,k.name,k.masked_prefix,k.permissions,k.created_at,k.last_used_at,k.rotated_at,k.revoked_at,
 coalesce(sum(u.total),0)::text AS total,coalesce(sum(u.successful),0)::text AS successful,coalesce(sum(u.failed),0)::text AS failed,
 coalesce(sum(u.total) FILTER(WHERE u.day=(now() AT TIME ZONE 'UTC')::date),0)::text AS today
 FROM api_keys k LEFT JOIN api_key_usage_daily u ON u.key_id=k.id WHERE k.connection_id=$1 GROUP BY k.id ORDER BY k.created_at,k.id`,[connectionID])).rows;
}
export async function createKey(db:PoolClient,scope:AccountScope,connectionID:string,input:{name:string;permissions:Record<string,unknown>}) {
 await ownedConnection(db,scope,connectionID);await enforceCount(db,scope,'key',connectionID);
 const permissions=confirmedGrants(input.permissions), issued=issueSecret(), id=randomUUID();
 const row=await db.query('INSERT INTO api_keys(id,connection_id,name,masked_prefix,permissions,digest) VALUES($1,$2,$3,$4,$5::jsonb,$6) RETURNING id,name,masked_prefix,permissions,created_at',[id,connectionID,input.name,issued.secret.slice(0,12),JSON.stringify(permissions),issued.digest]);
 return {...row.rows[0],secret:issued.secret};
}
export async function updateKey(db:PoolClient,scope:AccountScope,connectionID:string,id:string,input:{name?:string;permissions?:Record<string,unknown>}) {
 await ownedKey(db,scope,connectionID,id);
 const permissions=input.permissions===undefined?null:JSON.stringify(confirmedGrants(input.permissions));
 return (await db.query('UPDATE api_keys SET name=coalesce($2,name),permissions=coalesce($3::jsonb,permissions) WHERE id=$1 RETURNING id,name,masked_prefix,permissions,created_at,rotated_at',[id,input.name??null,permissions])).rows[0];
}
export async function rotateKey(db:PoolClient,scope:AccountScope,connectionID:string,id:string) {
 await ownedKey(db,scope,connectionID,id);
 const issued=issueSecret();
 const row=await db.query('UPDATE api_keys SET digest=$2,masked_prefix=$3,rotated_at=now() WHERE id=$1 RETURNING id,name,masked_prefix,permissions,created_at,rotated_at',[id,issued.digest,issued.secret.slice(0,12)]);
 return {...row.rows[0],secret:issued.secret};
}
export async function revokeKey(db:PoolClient,scope:AccountScope,connectionID:string,id:string) {
 await ownedKey(db,scope,connectionID,id,false);
 await db.query('UPDATE api_keys SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1',[id]);
 return {id,revoked:true};
}
