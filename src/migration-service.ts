import {createHash,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import type {AccountScope} from './account-service.js';
import {lockLibrary} from './sync-service.js';
import {nativeEditClock,setEditClock,archiveIntent} from './conflict-service.js';
import {migrationTables,decodeMigrationRow,migrationManifest,chooseMigrationVersion,assetSchema,quote,type Manifest,type MigrationRow,type MigrationAsset,type TableDefinition} from './migration-policy.js';
import {stable} from './api/behavior.js';
import {validateContent,analyzeContent} from './resource-content.js';
import {reconcileTags,reconcileNativeTaskBatch,reconcileTaskReferences} from './resource-indexes.js';
import {assetPaths} from './resource-clone.js';
import {stylePaths} from './resource-styles.js';
import type {Bucket} from './attachment-bucket.js';
import type {StagedFile} from './attachment-input.js';
import {maximumBytes,validateFileSize} from './attachment-policy.js';
import type {NodeJSON} from './editor/blocks.js';
const order=['spaces','folders','templates','documents','documentSnapshots','attachments','documentStyles','collections','collectionFields','collectionViews','collectionEntries','collectionValues','taskCompletions','dailyNoteSettings','calendarEventNotes','librarySpaceDefaults'];
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
const validID=(id:string)=>/^[A-Za-z0-9_-]{1,256}$/.test(id);
async function job(db:PoolClient,s:AccountScope,id:string,kind?:'legacy'|'transaction'){
 if(!validID(id))throw new AccessError(422,'migration_invalid_id');
 const j=(await db.query('SELECT * FROM library_migrations WHERE library_id=$1 AND id=$2 FOR UPDATE',[s.libraryID,id])).rows[0];
 if(!j||kind&&j.kind!==kind)throw new AccessError(404,'migration_not_found');
 return j;
}
async function requireFirstLegacyMigration(db:PoolClient,s:AccountScope,id:string,kind:string){
 if(kind!=='legacy')return;
 const prior=await db.query("SELECT 1 FROM library_migrations WHERE library_id=$1 AND id<>$2 AND kind='legacy' AND status='committed' AND receipt->>'verified'='true' AND receipt->>'status'='applied' LIMIT 1",[s.libraryID,id]);
 if(prior.rowCount)throw new AccessError(409,'legacy_migration_already_committed');
}
export async function beginMigration(db:PoolClient,s:AccountScope,id:string,manifest:Manifest,kind:'legacy'|'transaction'='legacy'){
 await lockLibrary(db,s.libraryID);if(!validID(id))throw new AccessError(422,'migration_invalid_id');
 await requireFirstLegacyMigration(db,s,id,kind);
 await db.query('INSERT INTO library_migrations(library_id,id,device_id,expected,kind) VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT DO NOTHING',[s.libraryID,id,s.deviceID,JSON.stringify(manifest),kind]);
 const j=await job(db,s,id,kind);if(j.kind!==kind||stable(j.expected)!==stable(manifest))throw new AccessError(409,'migration_manifest_changed');
 return {id,status:j.status};
}
export async function stageMigrationRows(db:PoolClient,s:AccountScope,id:string,encoded:string[],kind:'legacy'|'transaction'='legacy'){
 await lockLibrary(db,s.libraryID);const j=await job(db,s,id,kind);
 if(j.status==='committed')return {status:'committed'};
 await requireFirstLegacyMigration(db,s,id,kind);
 for(const base64 of encoded){
  const bytes=Buffer.from(base64,'base64');if(bytes.toString('base64')!==base64)throw new AccessError(422,'migration_invalid_encoding');
  const item=decodeMigrationRow(bytes);
  await db.query('INSERT INTO library_migration_rows(library_id,migration_id,record_name,encoded) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[s.libraryID,id,item.name,bytes]);
  const r=(await db.query('SELECT encoded FROM library_migration_rows WHERE library_id=$1 AND migration_id=$2 AND record_name=$3',[s.libraryID,id,item.name])).rows[0];
  if(!Buffer.from(r.encoded).equals(bytes))throw new AccessError(409,'migration_record_changed');
 }
 const count=Number((await db.query('SELECT count(*) FROM library_migration_rows WHERE library_id=$1 AND migration_id=$2',[s.libraryID,id])).rows[0].count);
 if(count>j.expected.rows)throw new AccessError(422,'migration_manifest_count_exceeded');
 return {rows:count};
}
export async function stageMigrationAsset(db:PoolClient,s:AccountScope,bucket:Bucket,id:string,encoded:string,file:StagedFile,kind:'legacy'|'transaction'='legacy'){
 await lockLibrary(db,s.libraryID);const j=await job(db,s,id,kind);if(j.status==='committed')return {status:'committed'};
 await requireFirstLegacyMigration(db,s,id,kind);
 const bytes=Buffer.from(encoded,'base64');if(bytes.toString('base64')!==encoded)throw new AccessError(422,'migration_invalid_encoding');
 let input:unknown;try{input=JSON.parse(bytes.toString('utf8'));}catch{throw new AccessError(422,'migration_invalid_asset');}
 const parsed=assetSchema.safeParse(input);if(!parsed.success)throw new AccessError(422,'migration_invalid_asset');
 const a=parsed.data;
 if(a.sha256!==file.sha256||a.bytes!==file.bytes)throw new AccessError(422,'migration_checksum_mismatch');
 const existing=(await db.query('SELECT * FROM library_migration_assets WHERE library_id=$1 AND migration_id=$2 AND path=$3',[s.libraryID,id,a.path])).rows[0];
 if(existing){if(!Buffer.from(existing.encoded).equals(bytes))throw new AccessError(409,'migration_asset_changed');return {status:'staged'};}
 // Serialize against object deletion and account quota consumption.
 await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('attachment-io',0))");
 let object=(await db.query('SELECT * FROM attachment_physical_objects WHERE library_id=$1 AND sha256=$2',[s.libraryID,a.sha256])).rows[0];
 if(object&&BigInt(object.byte_count)!==BigInt(a.bytes))throw new AccessError(409,'migration_checksum_mismatch');
 if(!object){
  const usage=(await db.query('SELECT lim.attachment_bytes,coalesce((SELECT sum(byte_count) FROM attachment_physical_objects WHERE library_id=$1),0) AS used,coalesce((SELECT sum(expected_bytes) FROM attachment_upload_sessions WHERE library_id=$1 AND completed_at IS NULL AND expires_at>now()),0) AS reserved FROM storage_allowances lim WHERE owner_key=$2',[s.libraryID,s.ownerKey])).rows[0];
  if(!usage)throw new AccessError(409,'storage_allowance_missing');
  validateFileSize(a.bytes,maximumBytes(),usage.attachment_bytes===null?null:BigInt(usage.attachment_bytes)-BigInt(usage.used)-BigInt(usage.reserved));
  const key='objects/'+sha(s.libraryID)+'/'+randomUUID();
  await bucket.put(key,file.source,a.bytes);
  object=(await db.query('INSERT INTO attachment_physical_objects(object_key,library_id,sha256,byte_count) VALUES($1,$2,$3,$4) RETURNING *',[key,s.libraryID,a.sha256,a.bytes])).rows[0];
 }
 await db.query('INSERT INTO library_migration_assets(library_id,migration_id,path,encoded,object_key,sha256,byte_count) VALUES($1,$2,$3,$4,$5,$6,$7)',[s.libraryID,id,a.path,bytes,object.object_key,a.sha256,a.bytes]);
 const count=Number((await db.query('SELECT count(*) FROM library_migration_assets WHERE library_id=$1 AND migration_id=$2',[s.libraryID,id])).rows[0].count);
 if(count>j.expected.assets)throw new AccessError(422,'migration_manifest_count_exceeded');
 return {status:'staged'};
}
function predicate(def:TableDefinition){return def.keys.map((k,i)=>quote(k)+'=$'+(i+1)).join(' AND ');}
function keyValues(row:MigrationRow,def:TableDefinition){return def.keys.map(k=>row.key[k]);}
async function owner(db:PoolClient,resource:string,payload:unknown){
 return (await db.query('SELECT * FROM sync_owner($1,$2::jsonb)',[resource,JSON.stringify(payload)])).rows[0];
}
function sqlValue(value:unknown,type:string){
 if(value===null)return null;
 if(type==='jsonb')return JSON.stringify(value);
 if(type==='bytea'){if(typeof value!=='string')throw new AccessError(422,'migration_invalid_blob');const b=Buffer.from(value,'base64');if(b.toString('base64')!==value)throw new AccessError(422,'migration_invalid_blob');return b;}
 if(type==='bigint'){if(typeof value!=='string'||! /^-?\d+$/.test(value))throw new AccessError(422,'migration_invalid_integer');return value;}
 if(type==='boolean'&&typeof value!=='boolean'||type==='double precision'&&(typeof value!=='number'||!Number.isFinite(value))||['text','timestamptz'].includes(type)&&typeof value!=='string')throw new AccessError(422,'migration_invalid_value');
 return value;
}
async function currentRow(db:PoolClient,s:AccountScope,row:MigrationRow,def:TableDefinition){
 const old=(await db.query('SELECT * FROM '+quote(row.resource)+' WHERE '+predicate(def),keyValues(row,def))).rows[0];
 if(old&&(await owner(db,row.resource,old)).library_id!==s.libraryID)throw new AccessError(409,'migration_identity_unavailable');
 return old;
}
async function putRow(db:PoolClient,s:AccountScope,row:MigrationRow,def:TableDefinition){
 const data={...row.payload!};
 if(row.resource==='folders'&&!Object.hasOwn(data,'pinnedDocumentIDsJSON')){
  const previous=(await db.query('SELECT "pinnedDocumentIDsJSON" FROM folders WHERE id=$1',[row.key.id])).rows[0];
  data.pinnedDocumentIDsJSON=previous?.pinnedDocumentIDsJSON??null;
 }
 if(row.resource==='documents'){
  const existing=(await db.query('SELECT revision::text FROM documents WHERE id=$1',[row.key.id])).rows[0];
  if(existing)data.revision=String(BigInt(existing.revision)+1n);
  const analysis=analyzeContent(data.tipTapJSON as NodeJSON);
  Object.assign(data,analysis,{wordCount:String(analysis.wordCount),characterCount:String(analysis.characterCount),estimatedReadingMinutes:String(analysis.estimatedReadingMinutes)});
 }
 if((await owner(db,row.resource,data)).library_id!==s.libraryID)throw new AccessError(422,'migration_wrong_owner');
 const columns=Object.keys(def.types);
 const args=columns.map(k=>sqlValue(data[k],def.types[k]));
 const assignments=columns.filter(k=>!def.keys.includes(k)).map(k=>quote(k)+'=excluded.'+quote(k));
 await db.query('INSERT INTO '+quote(row.resource)+'('+columns.map(quote).join(',')+') VALUES('+columns.map((_,i)=>'$'+(i+1)).join(',')+') ON CONFLICT('+def.keys.map(quote).join(',')+') '+(assignments.length?'DO UPDATE SET '+assignments.join(','):'DO NOTHING'),args);
}
async function archiveRow(db:PoolClient,s:AccountScope,id:string,row:MigrationRow,existing:unknown,reason:string){
 const clock=await nativeEditClock(db,s,id,row.baseRevision===undefined||row.baseRevision==='0'?row.changedAt:new Date().toISOString());
 await archiveIntent(db,s,'migration:'+id+':'+sha(row.resource+stable(row.key)),clock,row,existing,reason);
}
function referencedPaths(row:MigrationRow){
 const p=row.payload??{},out=new Set<string>();
 if(row.resource==='attachments'){for(const value of [p.relativePath,p.thumbnailRelativePath])if(typeof value==='string'&&value)out.add(value);}
 if(row.resource==='documents'||row.resource==='documentSnapshots'||row.resource==='templates'){
  if(p.tipTapJSON)for(const path of assetPaths(p.tipTapJSON as NodeJSON))out.add(path);
 }
 if(row.resource==='documentStyles'&&p.styleJSON)for(const path of stylePaths(p.styleJSON as any))out.add(path);
 if(row.resource==='documents'){
  const a=p.appearanceJSON as any;
  for(const value of [p.cover,a?.editorBackground?.imagePath,a?.innerPageBackground?.imagePath])if(typeof value==='string'&&value)out.add(value);
 }
 return out;
}
async function ensureAssetAliases(db:PoolClient,s:AccountScope,rows:MigrationRow[],assets:any[]){
 const byPath=new Map<string,any>(assets.map(a=>[a.path,a]));
 const used=new Set<string>();
 for(const row of rows){
  if(row.deleted)continue;
  const info=await owner(db,row.resource,row.payload);
  for(const path of referencedPaths(row)){
   used.add(path);const asset=byPath.get(path);
   const existing=(await db.query('SELECT * FROM storage_objects WHERE library_id=$1 AND relative_path=$2',[s.libraryID,path])).rows[0];
   if(existing){if(asset&&existing.sha256!==asset.sha256)throw new AccessError(409,'migration_asset_path_collision');continue;}
   if(!asset)throw new AccessError(422,'migration_missing_asset');
   await db.query("INSERT INTO storage_objects(library_id,object_key,relative_path,byte_count,sha256,content_type,state) VALUES($1,$2,$3,$4,$5,'application/octet-stream','ready')",[s.libraryID,asset.object_key,path,asset.byte_count,asset.sha256]);
   if(info.space_id)await db.query('INSERT INTO attachment_asset_owners(library_id,relative_path,space_id,document_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[s.libraryID,path,info.space_id,row.resource==='documents'?row.key.id:row.payload?.documentID??null]);
  }
 }
 // Stage unreferenced/losing assets in private recovery rather than silently dropping bytes.
 for(const asset of assets)if(!used.has(asset.path)){
  const path='recovery-'+sha(asset.path+':'+asset.sha256);
  await db.query("INSERT INTO storage_objects(library_id,object_key,relative_path,byte_count,sha256,content_type,state) VALUES($1,$2,$3,$4,$5,'application/octet-stream','ready') ON CONFLICT DO NOTHING",[s.libraryID,asset.object_key,path,asset.byte_count,asset.sha256]);
  await db.query('INSERT INTO sync_conflict_assets(library_id,relative_path) VALUES($1,$2) ON CONFLICT DO NOTHING',[s.libraryID,path]);
 }
}
async function validateGraph(db:PoolClient,s:AccountScope){
 const graphs=[['folders','parentFolderID'],['documents','parentDocumentID']];
 for(const [table,parent] of graphs){
  const cycle=(await db.query('WITH RECURSIVE chain(id,next,path,cycle) AS (SELECT t.id,t.'+quote(parent)+',ARRAY[t.id],false FROM '+quote(table)+' t JOIN spaces sp ON sp.id=t."spaceID" WHERE sp."libraryID"=$1 UNION ALL SELECT p.id,p.'+quote(parent)+',c.path||p.id,p.id=ANY(c.path) FROM chain c JOIN '+quote(table)+' p ON p.id=c.next WHERE NOT c.cycle) SELECT 1 FROM chain WHERE cycle LIMIT 1',[s.libraryID])).rowCount;
  if(cycle)throw new AccessError(409,'migration_graph_cycle');
 }
 if(!(await db.query('SELECT 1 FROM spaces WHERE "libraryID"=$1 AND NOT "isArchived" LIMIT 1',[s.libraryID])).rowCount)throw new AccessError(409,'migration_no_active_space');
 const bad=(await db.query('SELECT 1 FROM "librarySpaceDefaults" d LEFT JOIN spaces s ON s.id=d."spaceID" WHERE d."libraryID"=$1 AND (s.id IS NULL OR s."libraryID"<>$1 OR s."isArchived")',[s.libraryID])).rowCount;
 if(bad)throw new AccessError(409,'migration_invalid_default_space');
 const invalid=[
  'SELECT 1 FROM "collectionEntries" e JOIN collections c ON c.id=e."collectionID" JOIN documents d ON d.id=e."documentID" JOIN documents p ON p.id=c."documentID" JOIN spaces s ON s.id=d."spaceID" WHERE s."libraryID"=$1 AND (d."parentDocumentID" IS DISTINCT FROM c."documentID" OR d."spaceID"<>p."spaceID") LIMIT 1',
  'SELECT 1 FROM "collectionValues" v JOIN "collectionEntries" e ON e."documentID"=v."documentID" JOIN "collectionFields" f ON f.id=v."fieldID" JOIN documents d ON d.id=v."documentID" JOIN spaces s ON s.id=d."spaceID" WHERE s."libraryID"=$1 AND e."collectionID"<>f."collectionID" LIMIT 1',
  'SELECT 1 FROM collections c JOIN documents d ON d.id=c."documentID" JOIN spaces s ON s.id=d."spaceID" LEFT JOIN "collectionViews" v ON v.id=c."activeViewID" WHERE s."libraryID"=$1 AND (v.id IS NULL OR v."collectionID"<>c.id) LIMIT 1',
  'SELECT 1 FROM templates t JOIN documents d ON d.id=t."rootDocumentID" JOIN spaces s ON s.id=t."spaceID" WHERE s."libraryID"=$1 AND d."templateID" IS DISTINCT FROM t.id AND NOT(d."templateID" IS NULL AND t.id=\'template-mode-\'||d.id) LIMIT 1',
  'SELECT 1 FROM documents d JOIN templates t ON t.id=d."templateOriginID" JOIN spaces s ON s.id=d."spaceID" JOIN spaces q ON q.id=t."spaceID" WHERE s."libraryID"=$1 AND q."libraryID"<>s."libraryID" LIMIT 1',
  'SELECT 1 FROM "documentTaskReferences" r JOIN "documentTasks" t ON t.id=r."taskID" JOIN documents d ON d.id=r."documentID" JOIN documents p ON p.id=t."documentID" JOIN spaces s ON s.id=d."spaceID" WHERE s."libraryID"=$1 AND d."spaceID"<>p."spaceID" LIMIT 1'
 ];
 for(const query of invalid)if((await db.query(query,[s.libraryID])).rowCount)throw new AccessError(409,'migration_invalid_relationship');
 await db.query('SET CONSTRAINTS ALL IMMEDIATE');await db.query('SET CONSTRAINTS ALL DEFERRED');
}
// Retire only a provably untouched server-created placeholder, never an
// authored space. The explicitly captured native default wins only here.
async function untouchedBootstrapSpace(db:PoolClient,s:AccountScope,rows:MigrationRow[],kind:string){
 if(kind!=='legacy')return null;
 const desired=rows.find(r=>r.resource==='librarySpaceDefaults'&&!r.deleted)?.payload?.spaceID;
 if(typeof desired!=='string'||!rows.some(r=>r.resource==='spaces'&&!r.deleted&&r.key.id===desired&&r.payload?.isArchived===false))return null;
 const bootstrap=(await db.query("SELECT p.id FROM spaces p\n JOIN libraries l ON l.id=p.\"libraryID\" JOIN accounts a ON a.owner_key=l.\"ownerKey\"\n JOIN \"librarySpaceDefaults\" d ON d.\"libraryID\"=l.id AND d.\"spaceID\"=p.id\n WHERE l.id=$1 AND p.title='Personal' AND p.\"spaceDescription\" IS NULL AND p.icon IS NULL\n AND p.\"iconImageData\" IS NULL AND NOT p.\"isArchived\" AND p.\"sortOrder\"=0\n AND p.\"createdAt\"=l.\"createdAt\" AND p.\"updatedAt\"=p.\"createdAt\" AND a.created_at=l.\"createdAt\"\n AND (SELECT count(*) FROM sync_records WHERE library_id=l.id)=2\n AND NOT EXISTS(SELECT 1 FROM sync_records WHERE library_id=l.id AND (revision<>1 OR deleted OR edit_source<>'server' OR resource NOT IN ('spaces','librarySpaceDefaults')))\n AND NOT EXISTS(SELECT 1 FROM sync_device_state WHERE library_id=l.id AND initialized)\n AND NOT EXISTS(SELECT 1 FROM library_migrations WHERE library_id=l.id AND status='committed')",[s.libraryID])).rows[0]?.id;
 if(!bootstrap||rows.some(r=>r.resource==='spaces'&&r.key.id===bootstrap))return null;
 return {id:bootstrap,desired};
}
export async function migrationStatus(db:PoolClient,s:AccountScope,id:string,kind:'legacy'|'transaction'='legacy'){const j=await job(db,s,id,kind);return {receipt:j.receipt??null,status:j.status};}
export async function commitMigration(db:PoolClient,s:AccountScope,bucket:Bucket,id:string,expected:Manifest,kind:'legacy'|'transaction'='legacy'){
 await lockLibrary(db,s.libraryID);const j=await job(db,s,id,kind);
 if(stable(j.expected)!==stable(expected))throw new AccessError(409,'migration_manifest_changed');
 if(j.receipt)return j.receipt;
 await requireFirstLegacyMigration(db,s,id,kind);
 const staged=(await db.query('SELECT record_name AS name,encoded FROM library_migration_rows WHERE library_id=$1 AND migration_id=$2',[s.libraryID,id])).rows;
 const assets=(await db.query('SELECT path AS name,* FROM library_migration_assets WHERE library_id=$1 AND migration_id=$2',[s.libraryID,id])).rows;
 const verified=migrationManifest(staged,assets);
 if(stable(verified)!==stable(expected))throw new AccessError(409,'migration_manifest_incomplete');
 // Verify actual stored bytes, not just client-provided digests.
 for(const asset of assets){
  const stream=await bucket.get(asset.object_key);const hash=createHash('sha256');let bytes=0;
  for await(const chunk of stream){const b=Buffer.from(chunk);bytes+=b.length;hash.update(b);}
  if(hash.digest('hex')!==asset.sha256||BigInt(bytes)!==BigInt(asset.byte_count))throw new AccessError(409,'migration_checksum_mismatch');
 }
 await db.query('SELECT sync_seed_library($1)',[s.libraryID]);
 const decoded=staged.map(x=>decodeMigrationRow(Buffer.from(x.encoded)));
 const bootstrap=await untouchedBootstrapSpace(db,s,decoded.map(x=>x.row),j.kind);
 const winners:typeof decoded=[],losers:typeof decoded=[];
 for(const item of decoded){
  const row=item.row,old=await currentRow(db,s,row,item.definition);
  const ledger=(await db.query('SELECT * FROM sync_records WHERE library_id=$1 AND resource=$2 AND record_key=$3::jsonb',[s.libraryID,row.resource,JSON.stringify(row.key)])).rows[0];
  const clock=await nativeEditClock(db,s,id,row.baseRevision===undefined||row.baseRevision==='0'?row.changedAt:new Date().toISOString());
  // A permanent tombstone is authoritative. Equal timestamps keep committed data.
  if(row.baseRevision!==undefined&&j.kind!=='transaction')throw new AccessError(422,'migration_invalid_base');
  const conditional=row.baseRevision!==undefined;
  const matches=conditional&&(row.baseRevision==='0'?!ledger:!!ledger&&!ledger.deleted&&String(ledger.revision)===row.baseRevision);
  if(conditional?matches:((bootstrap&&row.resource==='librarySpaceDefaults'&&!row.deleted)||!ledger||chooseMigrationVersion(clock.changedAt,new Date(ledger.changed_at).toISOString(),ledger.deleted))){
   winners.push(item);
  }else{losers.push(item);await archiveRow(db,s,id,row,ledger??old,'newer_committed_migration_record');}
 }
 if(j.kind==='transaction'&&losers.length){
  for(const item of winners)await archiveRow(db,s,id,item.row,null,'atomic_native_transaction_superseded');
  await ensureAssetAliases(db,s,[],assets);
  const authoritative=[];
  for(const item of decoded){
   const r=(await db.query('SELECT resource,record_key,revision::text,deleted,payload,changed_at,edit_source FROM sync_records WHERE library_id=$1 AND resource=$2 AND record_key=$3::jsonb',[s.libraryID,item.row.resource,JSON.stringify(item.row.key)])).rows[0];
   if(r)authoritative.push(r);
   else authoritative.push({resource:item.row.resource,record_key:item.row.key,revision:'0',deleted:true,payload:null});
  }
  const head=(await db.query('SELECT cursor::text FROM sync_heads WHERE library_id=$1',[s.libraryID])).rows[0]?.cursor??'0';
  const receipt={migrationID:id,libraryID:s.libraryID,manifest:verified,pending:0,headCursor:head,verified:true,status:'superseded',authoritative};
  await db.query("UPDATE library_migrations SET status='committed',receipt=$3::jsonb,committed_at=now() WHERE library_id=$1 AND id=$2",[s.libraryID,id,JSON.stringify(receipt)]);
  return receipt;
 }
 // All writes are in one DB transaction. Parents first; permanent removals in reverse order.
 // Any invalid graph fails closed; no verification receipt is issued.
 for(const item of winners.filter(x=>x.row.deleted).sort((a,b)=>order.indexOf(b.row.resource)-order.indexOf(a.row.resource))){
  const row=item.row,old=await currentRow(db,s,row,item.definition);
  if(!old){
   await setEditClock(db,await nativeEditClock(db,s,id,row.baseRevision===undefined||row.baseRevision==='0'?row.changedAt:new Date().toISOString()),true);
   await db.query('SELECT sync_emit($1,NULL,$2,$3::jsonb,NULL,true,\'deleted\',NULL,ARRAY[]::text[],true,true)',[s.libraryID,row.resource,JSON.stringify(row.key)]);continue;
  }
  await setEditClock(db,await nativeEditClock(db,s,id,row.baseRevision===undefined||row.baseRevision==='0'?row.changedAt:new Date().toISOString()),true);
  if(row.resource==='documents'){
   const scope={libraryID:s.libraryID,spaceID:old.spaceID};
   // Derived references must be removed/reassigned while their original
   // document still exists, so ownership and sync tombstones remain resolvable.
   await reconcileTaskReferences(db,scope,row.key.id,{type:'doc',content:[]});
   await reconcileTags(db,scope,row.key.id,{type:'doc',content:[]});
  }
  await db.query('DELETE FROM '+quote(row.resource)+' WHERE '+predicate(item.definition),keyValues(row,item.definition));
 }
 for(const item of winners.filter(x=>!x.row.deleted&&x.row.resource!=='taskCompletions').sort((a,b)=>order.indexOf(a.row.resource)-order.indexOf(b.row.resource))){
  const row=item.row;
  await setEditClock(db,await nativeEditClock(db,s,id,row.baseRevision===undefined||row.baseRevision==='0'?row.changedAt:new Date().toISOString()),true);
  if(row.resource==='documents'||row.resource==='templates'||row.resource==='documentSnapshots'){
   const p=row.payload!;const root=validateContent(p.tipTapJSON as NodeJSON,true,{historicalSnapshot:j.kind==='legacy'&&row.resource==='documentSnapshots'});
   if(stable(root)!==stable(p.tipTapJSON))throw new AccessError(422,'migration_content_identity_missing');
   if(row.resource==='documents'){
    const daily=p.dailyNoteDate,space=p.spaceID;
    if(daily&&!p.isTrashed){
     const other=(await db.query('SELECT d.* FROM documents d JOIN spaces sp ON sp.id=d."spaceID" WHERE sp."libraryID"=$1 AND d."spaceID"=$2 AND d."dailyNoteDate"=$3 AND NOT d."isTrashed" AND d.id<>$4',[s.libraryID,space,daily,row.key.id])).rows[0];
     if(other)throw new AccessError(409,'migration_daily_note_collision');
    }
   }
  }
  await putRow(db,s,row,item.definition);
 }
 // Reconcile authored task/tag state; native task completion rows follow their derived tasks.
 const changedDocuments=winners.filter(x=>x.row.resource==='documents'&&!x.row.deleted).map(x=>x.row.key.id);
 const docs=(await db.query('SELECT d.* FROM documents d JOIN spaces s ON s.id=d."spaceID" WHERE s."libraryID"=$1 AND d.id=ANY($2::text[])',[s.libraryID,changedDocuments])).rows;
 await reconcileNativeTaskBatch(db,s.libraryID,docs);
 for(const d of docs)await reconcileTags(db,{libraryID:s.libraryID,spaceID:d.spaceID},d.id,d.tipTapJSON);
 for(const item of winners.filter(x=>!x.row.deleted&&x.row.resource==='taskCompletions')){
  await setEditClock(db,await nativeEditClock(db,s,id,item.row.changedAt),true);await putRow(db,s,item.row,item.definition);
 }
 if(bootstrap){
  const actual=(await db.query('SELECT "spaceID" FROM "librarySpaceDefaults" WHERE "libraryID"=$1',[s.libraryID])).rows[0]?.spaceID;
  if(actual!==bootstrap.desired)throw new AccessError(409,'migration_default_not_preserved');
  await setEditClock(db,await nativeEditClock(db,s,id,new Date().toISOString()));
  await db.query('DELETE FROM spaces WHERE id=$1 AND "libraryID"=$2',[bootstrap.id,s.libraryID]);
 }
 await ensureAssetAliases(db,s,winners.map(x=>x.row),assets);
 for(const item of losers)await db.query('SELECT sync_pin_conflict_assets($1,$2::jsonb)',[s.libraryID,JSON.stringify(item.row)]);
 await setEditClock(db,null);
 await validateGraph(db,s);
 const head=(await db.query('SELECT cursor::text FROM sync_heads WHERE library_id=$1',[s.libraryID])).rows[0]?.cursor??'0';
 const receipt={migrationID:id,libraryID:s.libraryID,manifest:verified,pending:0,headCursor:head,verified:true,status:'applied'};
 await db.query("UPDATE library_migrations SET status='committed',receipt=$3::jsonb,committed_at=now() WHERE library_id=$1 AND id=$2",[s.libraryID,id,JSON.stringify(receipt)]);
 return receipt;
}
