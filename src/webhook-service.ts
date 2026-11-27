import {randomUUID} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {request as httpsRequest} from 'node:https';
import type {PoolClient} from 'pg';
import {AccessError,authorizeJobKey} from './auth/authorization.js';
import {publicAddress} from './attachment-policy.js';
import {canReadEvent,readableCategories,seal,unseal,secretKey,webhookSignature,eventID,type FeedScope} from './sync-policy.js';
import type {ResourceScope} from './resource-scope.js';
const allowedCategories=new Set(['documents','blocks','folders','daily_notes','tasks','templates','collections','attachments','tags','styles']);
const key=(s:FeedScope)=>{if(!s.keyId||!s.connectionId)throw new AccessError(403,'integration_key_required');return s.keyId;};
const publicRow=(r:any)=>({id:r.id,destination:r.destination,categories:r.categories,enabled:r.enabled,revision:String(r.revision),createdAt:r.created_at,updatedAt:r.updated_at});
async function destination(raw:string){
 let u:URL;try{u=new URL(raw);}catch{throw new AccessError(422,'invalid_webhook_url');}
 if(u.protocol!=='https:'||u.username||u.password||u.hash||u.port&&u.port!=='443'||u.href.length>2048)throw new AccessError(422,'invalid_webhook_url');
 const addresses=await lookup(u.hostname.replace(/^\[|\]$/g,''),{all:true,verbatim:true});
 if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw new AccessError(422,'nonpublic_webhook_destination');
 return {url:u,address:addresses[0]};
}
function categories(s:ResourceScope,requested:string[]){
 const readable=new Set(readableCategories(s)),unique=[...new Set(requested)].sort();
 if(!unique.length||unique.some(c=>!allowedCategories.has(c)||!readable.has(c)))throw new AccessError(403,'insufficient_permission');
 return unique;
}
function encryptedSecret(id:string,secret:string){
 if(!/^[A-Za-z0-9_-]{43}$/.test(secret)||Buffer.from(secret,'base64url').length!==32)throw new AccessError(422,'invalid_webhook_secret');
 return seal(secret,secretKey('WEBHOOK_ENCRYPTION_KEY'),'webhook:'+id);
}
async function owned(db:PoolClient,s:FeedScope,id:string,lock=false){
 const r=(await db.query('SELECT * FROM webhook_subscriptions WHERE id=$1 AND library_id=$2 AND space_id=$3 AND connection_id=$4 AND key_id=$5 AND revoked_at IS NULL'+(lock?' FOR UPDATE':''),[id,s.libraryID,s.spaceID,s.connectionId,key(s)])).rows[0];
 if(!r)throw new AccessError(404,'webhook_not_found');return r;
}
export async function listWebhooks(db:PoolClient,s:FeedScope){
 const r=await db.query('SELECT * FROM webhook_subscriptions WHERE library_id=$1 AND space_id=$2 AND connection_id=$3 AND key_id=$4 AND revoked_at IS NULL ORDER BY id',[s.libraryID,s.spaceID,s.connectionId,key(s)]);
 return r.rows.map(publicRow);
}
export async function getWebhook(db:PoolClient,s:FeedScope,id:string){return publicRow(await owned(db,s,id));}
export async function createWebhook(db:PoolClient,s:FeedScope,input:{destination:string;categories:string[];secret:string}){
 const cats=categories(s,input.categories);const {url}=await destination(input.destination),id=randomUUID(),secret=encryptedSecret(id,input.secret);
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+s.libraryID]);
 const count=(await db.query('SELECT count(*)::int AS n FROM webhook_subscriptions WHERE key_id=$1 AND revoked_at IS NULL',[key(s)])).rows[0].n;
 if(count>=20)throw new AccessError(409,'webhook_subscription_limit');
 const row=(await db.query('INSERT INTO webhook_subscriptions(id,library_id,space_id,connection_id,key_id,destination,categories,encrypted_secret) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',[id,s.libraryID,s.spaceID,s.connectionId,key(s),url.href,cats,secret])).rows[0];
 return publicRow(row);
}
export async function updateWebhook(db:PoolClient,s:FeedScope,id:string,input:{revision:string;destination?:string;categories?:string[];secret?:string;enabled?:boolean}){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+s.libraryID]);
 const old=await owned(db,s,id,true);if(String(old.revision)!==input.revision)throw new AccessError(412,'stale_revision');
 const cats=input.categories?categories(s,input.categories):old.categories;
 if(input.enabled===true)categories(s,cats);
 const url=input.destination?(await destination(input.destination)).url.href:old.destination;
 const secret=input.secret?encryptedSecret(id,input.secret):old.encrypted_secret;
 const row=(await db.query('UPDATE webhook_subscriptions SET destination=$2,categories=$3,encrypted_secret=$4,enabled=$5,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *',[id,url,cats,secret,input.enabled??old.enabled])).rows[0];
 // Never send events queued for a previous destination, grant selection or signing credential.
 await db.query("UPDATE webhook_deliveries SET status='cancelled',claim_token=NULL,lease_until=NULL WHERE subscription_id=$1 AND status IN ('pending','processing')",[id]);
 return publicRow(row);
}
export async function deleteWebhook(db:PoolClient,s:FeedScope,id:string,revision:string){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+s.libraryID]);
 const r=await owned(db,s,id,true);if(String(r.revision)!==revision)throw new AccessError(412,'stale_revision');
 await db.query('UPDATE webhook_subscriptions SET revoked_at=now(),enabled=false,revision=revision+1,updated_at=now() WHERE id=$1',[id]);
 await db.query("UPDATE webhook_deliveries SET status='cancelled',claim_token=NULL,lease_until=NULL WHERE subscription_id=$1 AND status IN ('pending','processing')",[id]);
 return {id,deleted:true,revision:(BigInt(revision)+1n).toString()};
}
async function sendWebhook(raw:string,body:string,headers:Record<string,string>){
 const {url,address}=await destination(raw),signal=AbortSignal.timeout(10000);
 return new Promise<number>((resolve,reject)=>{
  const req=httpsRequest(url,{method:'POST',agent:false,signal,...{autoSelectFamily:false},lookup:(_h,_o,cb)=>cb(null,address.address,address.family),headers:{...headers,'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(body))}},res=>{
   const status=res.statusCode??0;res.destroy();resolve(status);
  });req.on('error',reject);req.end(body);
 });
}
type Transaction=<T>(work:(db:PoolClient)=>Promise<T>)=>Promise<T>;
export async function deliverNextWebhook(transaction:Transaction){
 const token=randomUUID();
 const claim=await transaction(async db=>{
  const r=(await db.query("SELECT subscription_id,cursor FROM webhook_deliveries WHERE (status='pending' AND available_at<=now()) OR (status='processing' AND lease_until<now()) ORDER BY available_at,cursor LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];
  if(!r)return null;
  await db.query("UPDATE webhook_deliveries SET status='processing',attempts=attempts+1,claim_token=$3,lease_until=now()+interval '1 minute' WHERE subscription_id=$1 AND cursor=$2",[r.subscription_id,r.cursor,token]);return r;
 });
 if(!claim)return false;
 await transaction(async db=>{
  // First revalidate the key, then acquire subscription/delivery locks in a consistent order.
  const hint=(await db.query('SELECT key_id FROM webhook_subscriptions WHERE id=$1',[claim.subscription_id])).rows[0];
  let scope:Awaited<ReturnType<typeof authorizeJobKey>>|undefined;
  if(hint){try{scope=await authorizeJobKey(db,hint.key_id,'get_v1_changes');}catch(e){if(!(e instanceof AccessError))throw e;}}
  const sub=(await db.query('SELECT * FROM webhook_subscriptions WHERE id=$1 FOR SHARE',[claim.subscription_id])).rows[0];
  const delivery=(await db.query("SELECT * FROM webhook_deliveries WHERE subscription_id=$1 AND cursor=$2 AND status='processing' AND claim_token=$3 FOR UPDATE",[claim.subscription_id,claim.cursor,token])).rows[0];
  if(!delivery)return;
  const finish=async(status:string,error:string|null=null,delay=0)=>db.query("UPDATE webhook_deliveries SET status=$4,last_error=$5,claim_token=NULL,lease_until=NULL,available_at=now()+($6::int*interval '1 second'),delivered_at=CASE WHEN $4='delivered' THEN now() ELSE delivered_at END WHERE subscription_id=$1 AND cursor=$2 AND claim_token=$3",[claim.subscription_id,claim.cursor,token,status,error,delay]);
  const event=delivery.event;
  if(!scope||!sub?.enabled||sub.revoked_at||scope.libraryID!==sub.library_id||scope.spaceID!==sub.space_id||scope.connectionId!==sub.connection_id||String(sub.revision)!==String(delivery.subscription_revision)||!sub.categories.includes(event.category)||!canReadEvent(scope,{space_id:event.spaceID,category:event.category,required_categories:event.requiredCategories})){await finish('cancelled','authorization_changed');return;}
  if(Number(delivery.attempts)>8){await finish('failed','delivery_retry_limit');return;}
  const id=eventID(sub.library_id,String(delivery.cursor)),timestamp=String(Math.floor(Date.now()/1000));
  const body=JSON.stringify({id,resource:event.resource,category:event.category,key:event.key,revision:event.revision,event:event.event,occurredAt:event.occurredAt});
  try{
   const secret=Buffer.from(unseal(sub.encrypted_secret,secretKey('WEBHOOK_ENCRYPTION_KEY'),'webhook:'+sub.id),'base64url');
   const status=await sendWebhook(sub.destination,body,{'Penned-Event-ID':id,'Penned-Timestamp':timestamp,'Penned-Signature':'v1='+webhookSignature(secret,timestamp,body)});
   if(status>=200&&status<300){await finish('delivered');return;}
   if(status>=300&&status<500&&status!==408&&status!==429){await finish('failed','destination_rejected');return;}
   throw new Error('delivery_retry');
  }catch{
   const attempts=Number(delivery.attempts);
   await finish(attempts>=8?'failed':'pending','delivery_failed',Math.min(3600,30*2**Math.max(0,attempts-1)));
  }
 });
 return true;
}

export async function listWebhookDeliveries(db:PoolClient,s:FeedScope,id:string){
 const sub=await owned(db,s,id),readable=readableCategories(s);
 const rows=(await db.query("SELECT cursor::text,event,status,attempts,last_error,available_at,delivered_at,created_at FROM webhook_deliveries WHERE subscription_id=$1 AND library_id=$2 AND event->>'category'=ANY($3::text[]) AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(event->'requiredCategories') AS req(category) WHERE NOT req.category=ANY($3::text[])) ORDER BY cursor DESC LIMIT 1000",[id,s.libraryID,readable])).rows;
 return rows.map(r=>({id:eventID(s.libraryID,r.cursor),subscriptionID:id,resource:r.event.resource,category:r.event.category,event:r.event.event,status:r.status,attempts:r.attempts,lastError:r.last_error,nextAttemptAt:r.status==='pending'?r.available_at:null,deliveredAt:r.delivered_at,createdAt:r.created_at}));
}
export async function retryWebhookDelivery(db:PoolClient,s:FeedScope,id:string,deliveryID:string,revision:string){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+s.libraryID]);
 const sub=await owned(db,s,id,true);
 if(String(sub.revision)!==revision)throw new AccessError(412,'stale_revision');
 if(!sub.enabled)throw new AccessError(409,'webhook_disabled');
 const rows=(await db.query("SELECT cursor::text,event,status,subscription_revision FROM webhook_deliveries WHERE subscription_id=$1 AND library_id=$2 AND created_at>=now()-interval '180 days' AND status='failed' FOR UPDATE",[id,s.libraryID])).rows;
 const r=rows.find(row=>eventID(s.libraryID,row.cursor)===deliveryID);
 if(!r||String(r.subscription_revision)!==String(sub.revision)||!sub.categories.includes(r.event.category)||!canReadEvent(s,{space_id:r.event.spaceID,category:r.event.category,required_categories:r.event.requiredCategories}))throw new AccessError(404,'retryable_delivery_not_found');
 await db.query("UPDATE webhook_deliveries SET status='pending',attempts=0,last_error=NULL,available_at=now(),claim_token=NULL,lease_until=NULL WHERE subscription_id=$1 AND cursor=$2",[id,r.cursor]);
 return {id:deliveryID,status:'pending'};
}
