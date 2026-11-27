import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {pool,transaction} from './database.js';
import {railwayBucket} from './attachment-bucket.js';
import {runAttachmentCleanup} from './attachment-cleanup.js';
import {attachmentTombstone,purgeDocument} from './sync-purge.js';
import {syncMaintenance} from './infrastructure-sync-maintenance.js';
import {deliverNextWebhook} from './webhook-service.js';
import {processNextOperation,hasRegisteredAsyncRoutes} from './api/routes.js';
import {attachmentServices} from './attachment-service.js';
import {externalChanges} from './sync-service.js';
import {createVerifiedBackup,pruneExpiredBackups} from './infrastructure-backup.js';
import {validateFeatureFlags,readPositiveInt,safeOrigin} from './infrastructure-policy.js';
import {readiness,recordHeartbeat,infrastructureLog,alertInfrastructure} from './infrastructure-health.js';
validateFeatureFlags();
let stopping=false,initialized=false;
const flags=(name:string)=>process.env[name]==='true';
const bucket=process.env.BUCKET?railwayBucket():undefined;
const services={...(bucket?attachmentServices(bucket):{}),readChanges:externalChanges,purgeDocument};
const jobs:{name:string;interval:number;work:()=>Promise<unknown>}[]=[];
const add=(name:string,interval:number,work:()=>Promise<unknown>)=>jobs.push({name,interval,work});
if(flags('SYNC_WORKER_ENABLED'))add('sync_maintenance',3600000,syncMaintenance);
if(flags('ATTACHMENT_CLEANUP_ENABLED')){
 if(!bucket)throw new Error('Cleanup requires configured storage');
 add('attachment_cleanup',60000,()=>runAttachmentCleanup(bucket,transaction,attachmentTombstone));
}
if(flags('CONNECT_ENABLED')&&flags('WEBHOOK_WORKER_ENABLED'))add('webhooks',1000,()=>deliverNextWebhook(transaction));
if(flags('CONNECT_ENABLED')&&flags('ASYNC_API_WORKER_ENABLED')){
 if(!hasRegisteredAsyncRoutes())throw new Error('No verified async routes enabled');
 add('async_api',1000,()=>processNextOperation(services));
}
if(flags('BACKUP_ENABLED')){
 const hours=readPositiveInt(process.env.BACKUP_INTERVAL_HOURS,24,1,720);
 // A deployment restart does not reset the backup interval. The latest verified
 // completion is checked before scheduling the next backup.
 add('backups',3600000,async()=>{
  const r=await pool.query("SELECT completed_at FROM infrastructure_backups WHERE status='verified' ORDER BY completed_at DESC LIMIT 1");
  if(!r.rows[0]||Date.now()-new Date(r.rows[0].completed_at).getTime()>=hours*3600000)await createVerifiedBackup();
 });
}
if(flags('BACKUP_ENABLED')&&flags('BACKUP_PRUNE_ENABLED'))add('backup_retention',3600000,pruneExpiredBackups);
if(flags('MONITORING_ENABLED')){
 const origin=safeOrigin(process.env.MONITOR_API_ORIGIN);
 add('backend_health',readPositiveInt(process.env.MONITOR_INTERVAL_SECONDS,60,15,3600)*1000,async()=>{
  const result=await fetch(origin+'/ready',{redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!result.ok)throw new Error('Backend readiness failed');
 });
 add('database_storage_health',60000,async()=>{if(!await readiness())throw new Error('Dependency health failed');});
 const maxLag=readPositiveInt(process.env.MONITOR_QUEUE_LAG_SECONDS,900,60,86400);
 add('queue_health',60000,async()=>{
  const queries:{name:string;sql:string}[]=[];
  if(flags('CONNECT_ENABLED')&&flags('ASYNC_API_WORKER_ENABLED'))queries.push({name:'async_api',sql:"SELECT count(*)::int AS count,coalesce(extract(epoch from now()-min(created_at)),0)::int AS lag FROM api_operations WHERE status IN ('pending','processing')"});
  if(flags('CONNECT_ENABLED')&&flags('WEBHOOK_WORKER_ENABLED'))queries.push({name:'webhooks',sql:"SELECT count(*)::int AS count,coalesce(extract(epoch from now()-min(available_at)),0)::int AS lag FROM webhook_deliveries WHERE status IN ('pending','processing') AND available_at<=now()"});
  if(flags('ATTACHMENT_CLEANUP_ENABLED'))queries.push({name:'attachment_deletions',sql:"SELECT count(*)::int AS count,coalesce(extract(epoch from now()-min(queued_at)),0)::int AS lag FROM attachment_object_deletions WHERE queued_at<=now()"});
  let stale=false;
  for(const q of queries){const r=(await pool.query(q.sql)).rows[0];infrastructureLog('queue_metrics',{queue:q.name,count:Number(r.count),lagSeconds:Number(r.lag)});if(Number(r.lag)>maxLag)stale=true;}
  if(stale)throw new Error('Queue lag threshold exceeded');
 });
 if(flags('BACKUP_ENABLED'))add('backup_freshness',3600000,async()=>{
  const hours=readPositiveInt(process.env.BACKUP_INTERVAL_HOURS,24,1,720);
  const grace=readPositiveInt(process.env.MONITOR_BACKUP_GRACE_HOURS,6,1,168);
  const r=(await pool.query("SELECT completed_at FROM infrastructure_backups WHERE status='verified' ORDER BY completed_at DESC LIMIT 1")).rows[0];
  if(!r){infrastructureLog('backup_not_yet_verified');throw new Error('No verified backup');}
  const ageHours=Math.round((Date.now()-new Date(r.completed_at).getTime())/3600000);
  infrastructureLog('backup_age',{ageHours});
  if(ageHours>hours+grace)throw new Error('Verified backup is stale');
 });

}
const state=new Map<string,{lastSuccess:number;lastAttempt:number;running:boolean;failureCount:number;alertedAt:number}>();
const alertAfter=readPositiveInt(process.env.MONITOR_FAILURE_THRESHOLD,3,1,100);
const alertCooldown=readPositiveInt(process.env.MONITOR_ALERT_COOLDOWN_SECONDS,3600,60,86400)*1000;
async function run(job:typeof jobs[number]){
 const s={lastSuccess:0,lastAttempt:0,running:false,failureCount:0,alertedAt:0};state.set(job.name,s);
 let lastReport=0;
 while(!stopping){
  const start=performance.now();s.running=true;s.lastAttempt=Date.now();
  try{
   await job.work();s.lastSuccess=Date.now();s.failureCount=0;
   if(Date.now()-lastReport>=60000){await recordHeartbeat(job.name,'ok',performance.now()-start);lastReport=Date.now();}
  }catch{
   s.failureCount++;
   infrastructureLog('worker_job_failed',{job:job.name,failures:s.failureCount});
   await recordHeartbeat(job.name,'error',performance.now()-start).catch(()=>{});
   if(s.failureCount>=alertAfter&&Date.now()-s.alertedAt>=alertCooldown){
    s.alertedAt=Date.now();await alertInfrastructure('worker_'+job.name+'_failure').catch(()=>infrastructureLog('alert_delivery_failed'));
   }
  }finally{s.running=false;}
  const waitUntil=Date.now()+job.interval;
  while(!stopping&&Date.now()<waitUntil)await delay(Math.min(1000,waitUntil-Date.now()));
 }
}
// Private service: only coarse health; never expose worker/database metrics publicly.
const server=createServer((_request,response)=>{
 const healthy=initialized&&!stopping&&[...state.entries()].every(([name,s])=>s.failureCount<alertAfter&&(!s.running||Date.now()-s.lastAttempt<(['backups','backup_retention'].includes(name)?3600000:300000)));
 response.writeHead(healthy?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});
 response.end(JSON.stringify({status:healthy?'ready':'unavailable'}));
});
server.listen(Number(process.env.PORT??3000),'::');
const stop=()=>{stopping=true;server.close();};
process.once('SIGTERM',stop);process.once('SIGINT',stop);
try{
 if(!await readiness())throw new Error('Worker dependencies unavailable');
 initialized=true;infrastructureLog('worker_started',{jobs:jobs.length});
 if(!jobs.length){while(!stopping)await delay(1000);}
 else await Promise.all(jobs.map(run));
}catch{infrastructureLog('worker_start_failed');process.exitCode=1;}
finally{server.close();await pool.end();}
