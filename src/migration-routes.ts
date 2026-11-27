import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {transaction} from './database.js';
import {requireAccount,type AccountScope} from './account-service.js';
import {AccessError} from './auth/authorization.js';
import {parse} from './api/behavior.js';
import {manifestSchema} from './migration-policy.js';
import {beginMigration,stageMigrationRows,stageMigrationAsset,commitMigration,migrationStatus} from './migration-service.js';
import {readMultipart} from './attachment-input.js';
import type {Bucket} from './attachment-bucket.js';
export function registerMigrationRoutes(app:FastifyInstance,bucket?:Bucket,runTransaction:typeof transaction=transaction){
 if(process.env.NATIVE_SYNC_ENABLED!=='true')return;
 const id=(req:FastifyRequest)=>parse(z.object({id:z.string().min(1).max(256)}),req.params).id;
 const run=<T>(req:FastifyRequest,fn:(db:PoolClient,s:AccountScope)=>Promise<T>)=>runTransaction(async db=>fn(db,await requireAccount(db,req.headers.authorization)));
 const storage=()=>{if(!bucket)throw new AccessError(503,'migration_storage_unavailable');return bucket;};
 for(const kind of ['legacy','transaction'] as const){
 if(kind==='legacy'&&process.env.NATIVE_MIGRATION_ENABLED!=='true')continue;
 const prefix=kind==='legacy'?'/internal/sync/migrations':'/internal/sync/records';
 app.post(prefix+'/:id/begin',req=>run(req,(db,s)=>beginMigration(db,s,id(req),parse(manifestSchema,req.body),kind)));
 app.post(prefix+'/:id/rows',{bodyLimit:16*1024*1024},req=>run(req,(db,s)=>stageMigrationRows(db,s,id(req),parse(z.object({rows:z.array(z.string()).min(1).max(50)}).strict(),req.body).rows,kind)));
 app.post(prefix+'/:id/assets',async req=>{
  const encoded=parse(z.object({manifest:z.string().max(4096)}).strict(),req.query).manifest;
  const migrationID=id(req),target=storage();
  // Authenticate before consuming an untrusted upload, but release all DB locks
  // while waiting on the network. Revalidate ownership and session at mutation.
  await run(req,async()=>undefined);
  const file=await readMultipart(req);
  try{return await run(req,(db,s)=>stageMigrationAsset(db,s,target,migrationID,encoded,file,kind));}finally{await file.dispose();}
 });
 app.post(prefix+'/:id/commit',req=>run(req,(db,s)=>commitMigration(db,s,storage(),id(req),parse(manifestSchema,req.body),kind)));
 app.get(prefix+'/:id',req=>run(req,(db,s)=>migrationStatus(db,s,id(req),kind)));
 }
}
