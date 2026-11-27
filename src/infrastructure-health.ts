import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {S3Client,ListObjectsV2Command} from '@aws-sdk/client-s3';
import type {FastifyInstance} from 'fastify';
import {pool} from './database.js';
import {readPositiveInt} from './infrastructure-policy.js';
type Check={ok:boolean;checkedAt:number};
let cached:Check|undefined,checking:Promise<Check>|undefined;
export function bucketProbe(){
 if(cached&&Date.now()-cached.checkedAt<15000)return Promise.resolve(cached);
 if(checking)return checking;
 checking=(async()=>{
  const {BUCKET,ENDPOINT,REGION,ACCESS_KEY_ID,SECRET_ACCESS_KEY}=process.env;
  let ok=false;
  if(BUCKET&&ENDPOINT&&REGION&&ACCESS_KEY_ID&&SECRET_ACCESS_KEY){
   const client=new S3Client({endpoint:ENDPOINT,region:REGION,credentials:{accessKeyId:ACCESS_KEY_ID,secretAccessKey:SECRET_ACCESS_KEY},forcePathStyle:process.env.BUCKET_PATH_STYLE==='true',maxAttempts:1});
   try{await client.send(new ListObjectsV2Command({Bucket:BUCKET,MaxKeys:1}),{abortSignal:AbortSignal.timeout(5000)});ok=true;}catch{}finally{client.destroy();}
  }
  return cached={ok,checkedAt:Date.now()};
 })().finally(()=>{checking=undefined;});
 return checking;
}
export async function databaseProbe(){
 try{
  const r=await pool.query({text:"SELECT to_regclass('public.libraries') IS NOT NULL AND to_regclass('public.accounts') IS NOT NULL AND to_regclass('public.attachment_physical_objects') IS NOT NULL AND to_regclass('public.infrastructure_heartbeat') IS NOT NULL AS ready",...{query_timeout:5000}});
  return r.rows[0]?.ready===true;
 }catch{return false;}
}
export async function readiness(){
 const strict=process.env.INFRASTRUCTURE_READY_REQUIRED==='true';
 if(!strict){try{await pool.query({text:'SELECT 1',...{query_timeout:5000}});return true;}catch{return false;}}
 const [db,storage]=await Promise.all([databaseProbe(),bucketProbe()]);
 return db&&storage.ok;
}
export function installMonitoring(app:FastifyInstance){
 if(process.env.MONITORING_ENABLED!=='true')return;
 const starts=new WeakMap<object,number>();
 const interval=readPositiveInt(process.env.MONITOR_LOG_INTERVAL_SECONDS,60,10,3600)*1000;
 let totals={requests:0,errors:0,clientErrors:0,sumMs:0,maxMs:0,slow:0};
 const slowThreshold=readPositiveInt(process.env.MONITOR_SLOW_REQUEST_MS,1500,100,600000);
 app.addHook('onRequest',async req=>{starts.set(req,performance.now());});
 app.addHook('onResponse',async(req,reply)=>{
  const duration=Math.round(performance.now()-(starts.get(req)??performance.now()));
  totals.requests++;totals.sumMs+=duration;totals.maxMs=Math.max(totals.maxMs,duration);
  if(reply.statusCode>=500)totals.errors++;else if(reply.statusCode>=400)totals.clientErrors++;
  if(duration>=slowThreshold)totals.slow++;
  // Route template only; never query strings, IDs, headers, content or raw errors.
  if(reply.statusCode>=500||duration>=slowThreshold)req.log.warn({event:'api_request_anomaly',route:req.routeOptions.url??'unmatched',method:req.method,status:reply.statusCode,durationMs:duration,requestId:req.id},'request anomaly');
 });
 const timer=setInterval(()=>{const snapshot=totals;totals={requests:0,errors:0,clientErrors:0,sumMs:0,maxMs:0,slow:0};app.log.info({event:'api_metrics',...snapshot,averageMs:snapshot.requests?snapshot.sumMs/snapshot.requests:0,intervalMs:interval},'request metrics');},interval);
 timer.unref();app.addHook('onClose',async()=>{clearInterval(timer);});
}
export async function recordHeartbeat(name:string,status:'ok'|'error',elapsedMs:number){
 await pool.query('INSERT INTO infrastructure_heartbeat(name,status,checked_at,last_success_at,elapsed_ms) VALUES($1,$2,now(),CASE WHEN $2=\'ok\' THEN now() ELSE NULL END,$3) ON CONFLICT(name) DO UPDATE SET status=EXCLUDED.status,checked_at=now(),last_success_at=coalesce(EXCLUDED.last_success_at,infrastructure_heartbeat.last_success_at),elapsed_ms=EXCLUDED.elapsed_ms',[name,status,Math.round(elapsedMs)]);
}
export function infrastructureLog(event:string,fields:Record<string,string|number|boolean>={}){
 console.log(JSON.stringify({event,time:new Date().toISOString(),...fields}));
}
export async function alertInfrastructure(event:string){
 // Operator-configured destination only. No payloads, URLs, IDs, credentials or raw errors.
 const target=process.env.MONITOR_ALERT_URL;if(!target)return;
 const url=new URL(target);if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid alert URL');
 const r=await fetch(url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',...(process.env.MONITOR_ALERT_TOKEN?{Authorization:'Bearer '+process.env.MONITOR_ALERT_TOKEN}:{})},body:JSON.stringify({event,time:new Date().toISOString(),environment:'production',incident:randomUUID()}),signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw new Error('Alert delivery failed');
}
