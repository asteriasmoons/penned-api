export function readPositiveInt(raw:string|undefined,fallback:number,min:number,max:number){
 if(raw===undefined||raw==='')return fallback;
 if(!/^[0-9]+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<min||Number(raw)>max)throw new Error('Invalid numeric infrastructure setting');
 return Number(raw);
}
const on=(env:NodeJS.ProcessEnv,key:string)=>env[key]==='true';
export function validateFeatureFlags(env:NodeJS.ProcessEnv=process.env){
 const names=['ACCOUNT_ENABLED','CONNECT_ENABLED','CONNECT_DOCS_ENABLED','CONNECT_PLAYGROUND_ENABLED','NATIVE_SYNC_ENABLED','NATIVE_MIGRATION_ENABLED','SYNC_WORKER_ENABLED','ATTACHMENT_CLEANUP_ENABLED','ASYNC_API_WORKER_ENABLED','WEBHOOK_WORKER_ENABLED','BACKUP_ENABLED','BACKUP_PRUNE_ENABLED','MONITORING_ENABLED','INFRASTRUCTURE_READY_REQUIRED'];
 for(const name of names)if(env[name]!==undefined&&!['true','false'].includes(env[name]!))throw new Error('Invalid infrastructure flag: '+name);
 if(on(env,'BACKUP_PRUNE_ENABLED')&&!on(env,'BACKUP_ENABLED'))throw new Error('Backup pruning requires backups');
 if(on(env,'CONNECT_PLAYGROUND_ENABLED')&&!on(env,'CONNECT_DOCS_ENABLED'))throw new Error('Playground requires documentation');
 if(['CONNECT_PLAYGROUND_ENABLED','ASYNC_API_WORKER_ENABLED','WEBHOOK_WORKER_ENABLED'].some(k=>on(env,k))&&!on(env,'CONNECT_ENABLED'))throw new Error('Connect execution feature gate closed');
 if(on(env,'NATIVE_SYNC_ENABLED')&&!on(env,'ACCOUNT_ENABLED'))throw new Error('Native sync requires accounts');
 if(on(env,'NATIVE_MIGRATION_ENABLED')&&!on(env,'NATIVE_SYNC_ENABLED'))throw new Error('Migration requires native sync');
 if(on(env,'SYNC_WORKER_ENABLED')&&!on(env,'NATIVE_SYNC_ENABLED'))throw new Error('Sync worker requires native sync');
}
export function safeOrigin(raw:string|undefined){
 if(!raw)throw new Error('Approved origin is not configured');
 const url=new URL(raw);
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.port)throw new Error('Invalid HTTPS origin');
 return url.origin;
}
