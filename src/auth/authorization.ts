import { randomBytes, createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { readFileSync } from 'node:fs';
const policies = JSON.parse(readFileSync(new URL('./policies.json', import.meta.url), 'utf8'));
export function issueSecret() {
  const secret = 'pnd_' + randomBytes(32).toString('base64url');
  return { secret, digest: digest(secret) };
}
function digest(secret: string) { return createHash('sha256').update(secret).digest('hex'); }
export class AccessError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
export async function authorize(db: PoolClient, authorization: string | undefined, operationId: string) {
  const match = /^Bearer (pnd_[A-Za-z0-9_-]{43})$/.exec(authorization ?? '');
  if (!match) throw new AccessError(401, 'invalid_key');
  return authorizeCredential(db,digest(match[1]),operationId,false);
}
// Server-internal only: workers revalidate the originating key without storing its secret.
export async function authorizeJobKey(db:PoolClient,keyId:string,operationId:string){
  return authorizeCredential(db,keyId,operationId,true);
}
export function operationPolicy(operationId:string){
  return (policies as Record<string,{enabled:boolean;availability:string;requirements:{category:string;action:string}[]}>)[operationId];
}
async function authorizeCredential(db:PoolClient,credential:string,operationId:string,byId:boolean){
  const result = await db.query(`SELECT k.id AS "keyId", c.id AS "connectionId", c."spaceID", s."libraryID", l."ownerKey", k.permissions
    FROM api_keys k JOIN api_connections c ON c.id=k.connection_id
    JOIN spaces s ON s.id=c."spaceID" JOIN libraries l ON l.id=s."libraryID"
    JOIN accounts a ON a.owner_key=l."ownerKey"
    WHERE a.status='active' AND k.${byId?'id':'digest'}=$1 AND k.revoked_at IS NULL AND c.revoked_at IS NULL
    AND c."ownerKey"=l."ownerKey" AND NOT s."isArchived"
    FOR SHARE OF k,c,s,l,a`, [credential]);
  const scope = result.rows[0];
  if (!scope) throw new AccessError(401, 'invalid_key');
  const policy = operationPolicy(operationId);
  if (!policy?.enabled || !['resource','metadata','deferred_resource_scope'].includes(policy.availability)) throw new AccessError(403,'operation_unavailable');
  for (const req of policy.requirements) {
    const grant = scope.permissions?.[req.category];
    if (grant !== 'read_write' && grant !== req.action) throw new AccessError(403,'insufficient_permission');
  }
  return Object.freeze({keyId:scope.keyId,connectionId:scope.connectionId,spaceID:scope.spaceID,libraryID:scope.libraryID,ownerKey:scope.ownerKey,permissions:Object.freeze({...scope.permissions}) as Readonly<Record<string,string>>});
}
export async function requireDocument(db:PoolClient, scope:{spaceID:string;libraryID:string}, id:string) {
  const result=await db.query(`SELECT d.id FROM documents d JOIN spaces s ON s.id=d."spaceID" WHERE d.id=$1 AND d."spaceID"=$2 AND s."libraryID"=$3 FOR SHARE OF d,s`,[id,scope.spaceID,scope.libraryID]);
  if (!result.rowCount) throw new AccessError(404,'resource_not_found');
}
