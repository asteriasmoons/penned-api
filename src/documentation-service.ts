import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import type {AccountScope} from './account-service.js';
import {AccessError} from './auth/authorization.js';
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const secret=()=>randomBytes(32).toString('base64url');
const token=/^[A-Za-z0-9_-]{43}$/;
export function documentationOrigin(){
 const raw=process.env.CONNECT_DOCS_ORIGIN;
 if(!raw)throw new AccessError(503,'documentation_origin_unavailable');
 let url:URL;try{url=new URL(raw);}catch{throw new AccessError(503,'documentation_origin_unavailable');}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/'||(url.port&&url.port!=='443'))throw new AccessError(503,'documentation_origin_unavailable');
 return url.origin;
}
export type DocsScope={viewID?:string;keyID:string;connectionID:string;spaceID:string;libraryID:string;permissions:Record<string,string>;keyName:string;connectionName:string;spaceName:string;executionEnabled?:boolean};
export const documentationContextPath=(connectionID:string,keyID:string)=>'/docs/connections/'+encodeURIComponent(connectionID)+'/keys/'+encodeURIComponent(keyID);
const keyProjection='k.id AS "keyID",c.id AS "connectionID",s.id AS "spaceID",l.id AS "libraryID",k.permissions,k.name AS "keyName",c.name AS "connectionName",s.title AS "spaceName"';
const keyJoins='api_keys k JOIN api_connections c ON c.id=k.connection_id JOIN spaces s ON s.id=c."spaceID" JOIN libraries l ON l.id=s."libraryID" JOIN accounts a ON a.owner_key=l."ownerKey"';
const active='a.status=\'active\' AND c."ownerKey"=l."ownerKey" AND c.revoked_at IS NULL AND k.revoked_at IS NULL AND NOT s."isArchived"';
export async function issueDocsLaunch(db:PoolClient,s:AccountScope,connectionID:string,keyID:string,executionEnabled=false){
 const origin=documentationOrigin();
 const row=(await db.query('SELECT k.digest FROM '+keyJoins+' WHERE '+active+' AND k.id=$1 AND c.id=$2 AND l.id=$3 AND a.owner_key=$4 FOR SHARE OF k,c,s,l',[keyID,connectionID,s.libraryID,s.ownerKey])).rows[0];
 if(!row)throw new AccessError(404,'key_not_found');
 // Expired, unused handoffs are disposable; authenticated browser identities
 // survive deployments and are invalidated by explicit credential/device state.
 await db.query('DELETE FROM connect_doc_views WHERE library_id=$1 AND browser_digest IS NULL AND ticket_until<now()',[s.libraryID]);
 const recent=(await db.query("SELECT count(*)::int AS n FROM connect_doc_views WHERE library_id=$1 AND created_at>now()-interval '2 minutes'",[s.libraryID])).rows[0].n;
 if(recent>=30)throw new AccessError(429,'documentation_launch_rate_limited');
 const ticket=secret(),id=randomUUID();
 await db.query("INSERT INTO connect_doc_views(id,library_id,device_id,connection_id,key_id,key_digest,ticket_digest,ticket_until,execution_enabled) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '120 seconds',$8)",[id,s.libraryID,s.deviceID,connectionID,keyID,row.digest,sha(ticket),executionEnabled]);
 return {url:origin+'/docs/start#'+ticket,expiresIn:120};
}
export async function redeemDocsLaunch(db:PoolClient,ticket:string){
 if(!token.test(ticket))throw new AccessError(401,'invalid_documentation_ticket');
 const row=(await db.query('SELECT v.id,k.id AS "keyID",c.id AS "connectionID" FROM connect_doc_views v JOIN ('+keyJoins+') ON k.id=v.key_id JOIN devices d ON d.id=v.device_id AND d.owner_key=a.owner_key WHERE '+active+' AND v.library_id=l.id AND v.connection_id=c.id AND v.key_digest=k.digest AND d.revoked_at IS NULL AND v.ticket_digest=$1 AND v.ticket_until>now() AND v.browser_digest IS NULL FOR UPDATE OF v',[sha(ticket)])).rows[0];
 if(!row)throw new AccessError(401,'invalid_documentation_ticket');
 const browser=secret();
 await db.query("UPDATE connect_doc_views SET browser_digest=$2,browser_until=now()+interval '400 days' WHERE id=$1",[row.id,sha(browser)]);
 return {viewID:row.id,browser,connectionID:row.connectionID,keyID:row.keyID};
}
export async function browserDocsScope(db:PoolClient,viewID:string,browser:string|undefined,lock=true):Promise<DocsScope>{
 if(!browser||!token.test(browser))throw new AccessError(401,'invalid_documentation_session');
 const row=(await db.query('SELECT '+keyProjection+',v.id AS "viewID",v.execution_enabled AS "executionEnabled" FROM connect_doc_views v JOIN ('+keyJoins+') ON k.id=v.key_id JOIN devices d ON d.id=v.device_id AND d.owner_key=a.owner_key WHERE '+active+' AND v.library_id=l.id AND v.connection_id=c.id AND v.key_digest=k.digest AND d.revoked_at IS NULL AND v.id=$1 AND v.browser_digest=$2'+(lock?' FOR SHARE OF v,k,c,s,l,d,a':''),[viewID,sha(browser)])).rows[0];
 if(!row)throw new AccessError(401,'invalid_documentation_session');
 return row;
}
export async function connectionDocsScope(db:PoolClient,connectionID:string,keyID:string,browser:string|undefined,lock=true):Promise<DocsScope>{
 if(!browser||!token.test(browser))throw new AccessError(401,'invalid_documentation_session');
 const view=(await db.query('SELECT id FROM connect_doc_views WHERE connection_id=$1 AND key_id=$2 AND browser_digest=$3',[connectionID,keyID,sha(browser)])).rows[0];
 if(!view)throw new AccessError(401,'invalid_documentation_session');
 return browserDocsScope(db,view.id,browser,lock);
}
export async function keyDocsScope(db:PoolClient,authorization:string|undefined):Promise<DocsScope>{
 const match=/^Bearer (pnd_[A-Za-z0-9_-]{43})$/.exec(authorization??'');
 if(!match)throw new AccessError(401,'invalid_key');
 const row=(await db.query('SELECT '+keyProjection+' FROM '+keyJoins+' WHERE '+active+' AND k.digest=$1 FOR SHARE OF k,c,s,l',[sha(match[1])])).rows[0];
 if(!row)throw new AccessError(401,'invalid_key');return row;
}
