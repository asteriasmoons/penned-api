import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdtemp,rm,stat,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pipeline} from 'node:stream/promises';
import {Readable,Transform} from 'node:stream';
import {spawn} from 'node:child_process';
import {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand} from '@aws-sdk/client-s3';
import type {PoolClient} from 'pg';
import {pool} from './database.js';
import {railwayBucket} from './attachment-bucket.js';
import {readPositiveInt} from './infrastructure-policy.js';
import {infrastructureLog} from './infrastructure-health.js';
import {retentionCandidates,backupKeys,type RetentionRow} from './infrastructure-retention-policy.js';
const prefix='penned-backup/v1/';
type Entry={objectKey:string;archiveKey:string;sha256:string;bytes:number;cipherSHA256:string;cipherBytes:number;iv:string;tag:string};
type Manifest={version:1;id:string;createdAt:string;database:Entry;assets:Entry[];excluded:string[]};
const env=(name:string)=>{const v=process.env[name];if(!v)throw new Error('Backup configuration missing: '+name);return v;};
const key=()=>{const v=env('BACKUP_ENCRYPTION_KEY');if(!/^[a-f0-9]{64}$/i.test(v))throw new Error('Invalid backup encryption key');return Buffer.from(v,'hex');};
function destination(){
 const bucket=env('BACKUP_BUCKET'),endpoint=env('BACKUP_ENDPOINT');
 const target=new URL(endpoint);
 if(target.protocol!=='https:'||target.username||target.password||bucket===process.env.BUCKET)throw new Error('Backup must use a separate private bucket');
 const client=new S3Client({endpoint,region:env('BACKUP_REGION'),credentials:{accessKeyId:env('BACKUP_ACCESS_KEY_ID'),secretAccessKey:env('BACKUP_SECRET_ACCESS_KEY')},forcePathStyle:process.env.BACKUP_BUCKET_PATH_STYLE==='true',requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED'});
 return {client,bucket};
}
type Target=ReturnType<typeof destination>;
function meter(){
 const hash=createHash('sha256');let bytes=0;
 const stream=new Transform({transform(chunk,_enc,cb){bytes+=chunk.length;hash.update(chunk);cb(null,chunk);}});
 return {stream,finish:()=>({sha256:hash.digest('hex'),bytes})};
}
async function encryptFile(source:Readable,file:string,archiveKey:string,objectKey:string):Promise<Entry>{
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),iv),plain=meter(),encrypted=meter();
 cipher.setAAD(Buffer.from(archiveKey));
 await pipeline(source,plain.stream,cipher,encrypted.stream,createWriteStream(file,{mode:0o600,flags:'wx'}));
 const p=plain.finish(),c=encrypted.finish();
 return {objectKey,archiveKey,sha256:p.sha256,bytes:p.bytes,cipherSHA256:c.sha256,cipherBytes:c.bytes,iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex')};
}
async function encryptedObject(target:Target,entry:Entry):Promise<Readable>{
 const r=await target.client.send(new GetObjectCommand({Bucket:target.bucket,Key:entry.archiveKey}),{abortSignal:AbortSignal.timeout(15*60*1000)});
 if(!r.Body)throw new Error('Backup object missing');
 return r.Body as Readable;
}
async function verifyEntry(target:Target,entry:Entry,output?:string){
 const cipher=meter(),plain=meter(),decipher=createDecipheriv('aes-256-gcm',key(),Buffer.from(entry.iv,'hex'));
 decipher.setAAD(Buffer.from(entry.archiveKey));decipher.setAuthTag(Buffer.from(entry.tag,'hex'));
 const sink=output?createWriteStream(output,{flags:'wx',mode:0o600}):new Transform({transform(_chunk,_encoding,cb){cb();}});
 await pipeline(await encryptedObject(target,entry),cipher.stream,decipher,plain.stream,sink);
 const c=cipher.finish(),p=plain.finish();
 if(c.sha256!==entry.cipherSHA256||c.bytes!==entry.cipherBytes||p.sha256!==entry.sha256||p.bytes!==entry.bytes)throw new Error('Backup integrity mismatch');
}
async function archive(target:Target,source:Readable,dir:string,objectKey:string,archiveKey:string,expected?:{sha256:string;bytes:number}){
 const path=join(dir,randomUUID());
 try{
  const entry=await encryptFile(source,path,archiveKey,objectKey);
  if(expected&&(entry.sha256!==expected.sha256||entry.bytes!==expected.bytes))throw new Error('Live attachment integrity mismatch');
  if(entry.cipherBytes>5*1024**3)throw new Error('Backup object exceeds single PUT limit; multipart backup required');
  await target.client.send(new PutObjectCommand({Bucket:target.bucket,Key:archiveKey,Body:createReadStream(path),ContentLength:entry.cipherBytes,ContentType:'application/octet-stream'}),{abortSignal:AbortSignal.timeout(15*60*1000)});
  // Download, authenticate and hash the remote copy before marking success.
  await verifyEntry(target,entry);
  return entry;
 }finally{await rm(path,{force:true});}
}
function pgEnv(){
 const url=new URL(env('DATABASE_URL'));
 if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.pathname.slice(1))throw new Error('Invalid database URL');
 const sslmode=url.searchParams.get('sslmode')??'prefer';
 if(!['disable','allow','prefer','require','verify-ca','verify-full'].includes(sslmode)||[...url.searchParams.keys()].some(k=>k!=='sslmode'))throw new Error('Unsupported backup database URL options');
 return {...process.env,PGHOST:url.hostname.replace(/^\[|\]$/g,''),PGPORT:url.port||'5432',PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGSSLMODE:sslmode,PGCONNECT_TIMEOUT:'10'};
}
async function command(program:string,args:string[],environment:NodeJS.ProcessEnv=process.env){
 await new Promise<void>((resolve,reject)=>{
  const child=spawn(program,args,{env:environment,stdio:['ignore','ignore','ignore'],signal:AbortSignal.timeout(30*60*1000)});
  child.once('error',()=>reject(new Error(program+' unavailable or timed out')));
  child.once('exit',code=>code===0?resolve():reject(new Error(program+' failed')));
 });
}
async function rows(db:PoolClient){
 const result=await db.query('SELECT object_key,sha256,byte_count::text AS bytes FROM attachment_physical_objects ORDER BY object_key');
 return result.rows.map(r=>{const bytes=Number(r.bytes);if(!Number.isSafeInteger(bytes)||bytes<0)throw new Error('Invalid attachment size');return {objectKey:String(r.object_key),sha256:String(r.sha256),bytes};});
}
async function putSmall(target:Target,name:string,bytes:Buffer){
 await target.client.send(new PutObjectCommand({Bucket:target.bucket,Key:name,Body:bytes,ContentLength:bytes.length,ContentType:'application/octet-stream'}),{abortSignal:AbortSignal.timeout(30000)});
}
async function readSmall(target:Target,name:string,max:number){
 const r=await target.client.send(new GetObjectCommand({Bucket:target.bucket,Key:name}),{abortSignal:AbortSignal.timeout(30000)});
 if(!r.Body||r.ContentLength===undefined||r.ContentLength>max)throw new Error('Invalid backup metadata');
 const chunks:Buffer[]=[];let size=0;
 for await(const chunk of r.Body as Readable){const b=Buffer.from(chunk);size+=b.length;if(size>max)throw new Error('Backup metadata too large');chunks.push(b);}
 return Buffer.concat(chunks);
}
export async function createVerifiedBackup(){
 if(process.env.BACKUP_ENABLED!=='true')throw new Error('Backup release gate closed');
 const id=randomUUID(),root=prefix+id+'/',target=destination(),source=railwayBucket(),dir=await mkdtemp(join(tmpdir(),'penned-backup-'));
 const db=await pool.connect();let locked=false,inTransaction=false,registered=false,discard=false;
 try{
  const lock=await db.query("SELECT pg_try_advisory_lock(hashtextextended('penned-backup-io',0)) AS acquired");
  if(!lock.rows[0]?.acquired)return false;
  locked=true;
  await db.query("INSERT INTO infrastructure_backups(id,status) VALUES($1,'running')",[id]);registered=true;
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
  const snap=await db.query('SELECT pg_export_snapshot() AS snapshot');
  const list=await rows(db);
  // One consistent PostgreSQL snapshot supplies both the dump and the committed
  // immutable-object inventory. Physical cleanup waits until the archive is verified.
  const dump=join(dir,'database.dump');
  await command('pg_dump',['--format=custom','--no-owner','--no-privileges','--snapshot='+snap.rows[0].snapshot,'--file='+dump],pgEnv());
  await command('pg_restore',['--list',dump]);
  await db.query('COMMIT');inTransaction=false;
  const database=await archive(target,createReadStream(dump),dir,'database.dump',root+'database.bin');
  await rm(dump,{force:true});
  const assets:Entry[]=[];
  for(const [index,item] of list.entries()){
   assets.push(await archive(target,await source.get(item.objectKey),dir,item.objectKey,root+'assets/'+String(index),item));
  }
  const manifest:Manifest={version:1,id,createdAt:new Date().toISOString(),database,assets,excluded:['uncommitted signed-upload staging objects; invalidate outstanding uploads on recovery','profile/avatar objects outside the physical attachment inventory; verify separately','external provider-owned data and secrets; restore those from separate secure configuration']};
  const manifestEntry=await archive(target,Readable.from([Buffer.from(JSON.stringify(manifest))]),dir,'manifest.json',root+'manifest.bin');
  // The completion marker is published last; it contains only encrypted manifest metadata.
  await putSmall(target,root+'complete.json',Buffer.from(JSON.stringify(manifestEntry)));
  const marker=JSON.parse((await readSmall(target,root+'complete.json',65536)).toString('utf8'));
  if(JSON.stringify(marker)!==JSON.stringify(manifestEntry))throw new Error('Backup marker verification failed');
  await db.query("UPDATE infrastructure_backups SET status='verified',completed_at=now(),manifest_key=$2,object_count=$3,total_bytes=$4 WHERE id=$1",[id,root+'complete.json',assets.length,database.bytes+assets.reduce((sum,x)=>sum+x.bytes,0)]);
  infrastructureLog('backup_verified',{objects:assets.length,bytes:database.bytes+assets.reduce((sum,x)=>sum+x.bytes,0)});
  return true;
 }catch(e){
  if(inTransaction){try{await db.query('ROLLBACK');}catch{discard=true;}inTransaction=false;}
  if(registered&&!discard)await db.query("UPDATE infrastructure_backups SET status='failed',completed_at=now() WHERE id=$1",[id]).catch(()=>{discard=true;});
  infrastructureLog('backup_failed');throw e;
 }finally{
  if(locked&&!discard)await db.query("SELECT pg_advisory_unlock(hashtextextended('penned-backup-io',0))").catch(()=>{discard=true;});
  db.release(discard);target.client.destroy();await rm(dir,{recursive:true,force:true});
 }
}
export async function verifyBackup(id:string,exportDir?:string){
 if(!/^[a-f0-9-]{36}$/i.test(id))throw new Error('Invalid backup identifier');
 const root=prefix+id+'/',target=destination(),dir=await mkdtemp(join(tmpdir(),'penned-verify-'));
 try{
  const meta:Entry=JSON.parse((await readSmall(target,root+'complete.json',65536)).toString('utf8'));
  if(meta.archiveKey!==root+'manifest.bin')throw new Error('Invalid manifest location');
  const manifestFile=join(dir,'manifest.json');
  await verifyEntry(target,meta,manifestFile);
  const manifest:Manifest=JSON.parse(await readFile(manifestFile,'utf8'));
  if(manifest.version!==1||manifest.id!==id||manifest.database.archiveKey!==root+'database.bin'||!Array.isArray(manifest.assets))throw new Error('Invalid backup manifest');
  const output=exportDir??dir;
  if(exportDir){
   const s=await stat(exportDir);if(!s.isDirectory())throw new Error('Recovery export directory required');
  }
  const dump=join(output,'database.dump');
  await verifyEntry(target,manifest.database,dump);
  await command('pg_restore',['--list',dump]);
  for(const [i,item] of manifest.assets.entries()){
   if(item.archiveKey!==root+'assets/'+String(i))throw new Error('Invalid asset archive path');
   await verifyEntry(target,item,exportDir?join(output,'asset-'+String(i)):undefined);
  }
  if(exportDir)await writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2),{mode:0o600,flag:'wx'});
  return {verified:true,assets:manifest.assets.length};
 }finally{target.client.destroy();await rm(dir,{recursive:true,force:true});}
}

 // Activated separately only after a complete restore rehearsal. Serializes
 // with backup creation and deletes exclusively from the configured backup bucket.
 export async function pruneExpiredBackups(){
  if(process.env.BACKUP_ENABLED!=='true'||process.env.BACKUP_PRUNE_ENABLED!=='true')return 0;
  const days=readPositiveInt(process.env.BACKUP_RETENTION_DAYS,30,1,3650);
  const fresh=readPositiveInt(process.env.BACKUP_INTERVAL_HOURS,24,1,720)+readPositiveInt(process.env.MONITOR_BACKUP_GRACE_HOURS,6,1,168);
  const target=destination();let db:PoolClient|undefined,locked=false,discard=false,pruned=0;
  try{
   db=await pool.connect();
   const lock=await db.query("SELECT pg_try_advisory_lock(hashtextextended('penned-backup-io',0)) AS acquired");
   if(!lock.rows[0]?.acquired)return 0;
   locked=true;
   const records=(await db.query("SELECT id,status,completed_at,object_count::text,manifest_key FROM infrastructure_backups WHERE status IN ('verified','pruning')")).rows as RetentionRow[];
   const candidates=retentionCandidates(records,Date.now(),days,fresh);
   if(!candidates.length)return 0;
   // Recheck the latest verified archive before discarding any older recovery set.
   const latest=records.filter(r=>r.status==='verified'&&r.completed_at!==null&&Number.isFinite(new Date(r.completed_at).getTime())&&new Date(r.completed_at).getTime()<=Date.now()).sort((a,b)=>new Date(b.completed_at!).getTime()-new Date(a.completed_at!).getTime()||a.id.localeCompare(b.id))[0];
   if(!latest)throw new Error('No verified recovery set');
   await verifyBackup(latest.id);
   for(const row of candidates){
    // Validate inventory before changing status. Never delete a failed/incomplete backup.
    const keys=backupKeys(row);const first=keys.next();
    if(first.done)throw new Error('Backup inventory missing');
    const marked=await db.query("UPDATE infrastructure_backups SET status='pruning',prune_started_at=coalesce(prune_started_at,now()) WHERE id=$1 AND status IN ('verified','pruning') RETURNING id",[row.id]);
    if(!marked.rowCount)continue;
    const remove=async (key:string)=>{await target.client.send(new DeleteObjectCommand({Bucket:target.bucket,Key:key}),{abortSignal:AbortSignal.timeout(30000)});};
    await remove(first.value);
    for(const key of keys)await remove(key);
    await db.query("UPDATE infrastructure_backups SET status='pruned',pruned_at=now() WHERE id=$1 AND status='pruning'",[row.id]);
    pruned++;
   }
   infrastructureLog('backup_retention_completed',{pruned,retentionDays:days});
   return pruned;
  }finally{
   if(db){if(locked)await db.query("SELECT pg_advisory_unlock(hashtextextended('penned-backup-io',0))").catch(()=>{discard=true;});db.release(discard);}
   target.client.destroy();
  }
 }
