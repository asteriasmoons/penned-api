import {randomUUID,createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import type {AccountScope} from './account-service.js';
import {parseCursor,encodeCursor,decodeCursor,readableCategories,eventID,type FeedScope} from './sync-policy.js';
import {handlers,type Context} from './api/handlers.js';
import type {DownstreamServices} from './api/downstream.js';
import {parse,stable} from './api/behavior.js';
import {documentRow,type ResourceScope} from './resource-scope.js';
import {withNativeIdentities} from './sync-identities.js';
import {orderedMutations,requiredMutationTargets,type Target} from './sync-mutation-policy.js';
import {runNativeCommand} from './sync-native-commands.js';
import {chooseConflictOutcome,automaticConflictCodes} from './conflict-policy.js';
import {nativeEditClock,setEditClock,archiveIntent,type EditClock} from './conflict-service.js';

export async function lockLibrary(db:PoolClient,libraryID:string){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+libraryID]);
 await db.query('INSERT INTO sync_heads(library_id) VALUES($1) ON CONFLICT DO NOTHING',[libraryID]);
}
async function head(db:PoolClient,libraryID:string){
 const r=(await db.query('SELECT cursor::text,retained_after::text FROM sync_heads WHERE library_id=$1',[libraryID])).rows[0];
 return r??{cursor:'0',retained_after:'0'};
}
function assertCursor(cursor:string,h:{cursor:string;retained_after:string}){
 const n=parseCursor(cursor);
 if(n>parseCursor(h.cursor))throw new AccessError(422,'sync_cursor_ahead');
 if(n<parseCursor(h.retained_after))throw new AccessError(409,'sync_snapshot_required');
}
const limit=(n:number,max=500)=>{if(!Number.isInteger(n)||n<1||n>max)throw new AccessError(422,'invalid_sync_limit');return n;};
async function state(db:PoolClient,s:AccountScope){
 await db.query('INSERT INTO sync_device_state(library_id,device_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[s.libraryID,s.deviceID]);
 return (await db.query('SELECT * FROM sync_device_state WHERE library_id=$1 AND device_id=$2 FOR UPDATE',[s.libraryID,s.deviceID])).rows[0];
}
export async function beginSnapshot(db:PoolClient,s:AccountScope){
 await lockLibrary(db,s.libraryID);await state(db,s);await db.query('SELECT sync_seed_library($1)',[s.libraryID]);const h=await head(db,s.libraryID),id=randomUUID();
 const active=(await db.query('SELECT id,cursor::text,item_count::text,expires_at FROM sync_snapshots WHERE library_id=$1 AND device_id=$2 AND expires_at>now() ORDER BY created_at DESC LIMIT 1',[s.libraryID,s.deviceID])).rows[0];
 const legacyHead=(await db.query("SELECT receipt->>'headCursor' AS cursor FROM library_migrations WHERE library_id=$1 AND kind='legacy' AND status='committed' AND receipt->>'status'='applied' AND receipt->>'verified'='true' ORDER BY committed_at,id LIMIT 1",[s.libraryID])).rows[0]?.cursor??'0';
 if(active&&BigInt(active.cursor)>=BigInt(h.retained_after)&&BigInt(active.cursor)>=BigInt(legacyHead))return {snapshotID:active.id,cursor:active.cursor,itemCount:active.item_count,expiresAt:active.expires_at,attachments:'previews_first_originals_on_demand',preserveLocalOutbox:true};
 await db.query('DELETE FROM sync_snapshots WHERE library_id=$1 AND device_id=$2',[s.libraryID,s.deviceID]);
 await db.query("INSERT INTO sync_snapshots(id,library_id,device_id,cursor,expires_at) VALUES($1,$2,$3,$4,now()+interval '24 hours')",[id,s.libraryID,s.deviceID,h.cursor]);
 await db.query("INSERT INTO sync_snapshot_items(snapshot_id,ordinal,resource,record_key,revision,payload,changed_at,edit_source) SELECT $1,row_number() OVER(ORDER BY CASE resource WHEN 'spaces' THEN 0 WHEN 'folders' THEN 1 WHEN 'templates' THEN 2 WHEN 'documents' THEN 3 WHEN 'collections' THEN 4 WHEN 'collectionFields' THEN 5 WHEN 'collectionViews' THEN 6 WHEN 'collectionEntries' THEN 7 WHEN 'collectionValues' THEN 8 WHEN 'documentTasks' THEN 9 WHEN 'taskCompletions' THEN 10 ELSE 11 END,resource,record_key::text),resource,record_key,revision,payload,changed_at,edit_source FROM sync_records WHERE library_id=$2 AND NOT deleted",[id,s.libraryID]);
 const r=(await db.query('UPDATE sync_snapshots SET item_count=(SELECT count(*) FROM sync_snapshot_items WHERE snapshot_id=$1) WHERE id=$1 RETURNING item_count::text,expires_at',[id])).rows[0];
 return {snapshotID:id,cursor:h.cursor,itemCount:r.item_count,expiresAt:r.expires_at,attachments:'previews_first_originals_on_demand',preserveLocalOutbox:true};
}
async function ownedSnapshot(db:PoolClient,s:AccountScope,id:string){
 const r=(await db.query('SELECT * FROM sync_snapshots WHERE id=$1 AND library_id=$2 AND device_id=$3 AND expires_at>now() FOR UPDATE',[id,s.libraryID,s.deviceID])).rows[0];
 if(!r)throw new AccessError(409,'sync_snapshot_expired');return r;
}
export async function snapshotPage(db:PoolClient,s:AccountScope,id:string,after:string,pageSize=200){
 parseCursor(after);limit(pageSize);
 const snap=await ownedSnapshot(db,s,id);
 if(BigInt(after)>BigInt(snap.delivered_count))throw new AccessError(409,'snapshot_page_not_delivered');
 const rows=(await db.query('SELECT ordinal::text,resource,record_key,revision::text,payload,changed_at,edit_source FROM sync_snapshot_items WHERE snapshot_id=$1 AND ordinal>$2 ORDER BY sync_snapshot_items.ordinal LIMIT $3',[id,after,pageSize])).rows;
 const next=rows.at(-1)?.ordinal??after;
 await db.query('UPDATE sync_snapshots SET delivered_count=greatest(delivered_count,$2::bigint) WHERE id=$1',[id,next]);
 return {items:rows,nextAfter:next,hasMore:BigInt(next)<BigInt(snap.item_count),cursor:String(snap.cursor)};
}
export async function acknowledgeSnapshot(db:PoolClient,s:AccountScope,id:string){
 await lockLibrary(db,s.libraryID);const st=await state(db,s);const h=await head(db,s.libraryID);
 if(st.last_snapshot_id===id)return {cursor:String(st.last_snapshot_cursor)};
 const snap=await ownedSnapshot(db,s,id);
 assertCursor(String(snap.cursor),h);
 if(BigInt(snap.delivered_count)!==BigInt(snap.item_count))throw new AccessError(409,'snapshot_not_fully_delivered');
 await db.query('UPDATE sync_device_state SET initialized=true,acknowledged_cursor=$3,delivered_cursor=$3,last_success_at=now(),last_snapshot_id=$4,last_snapshot_cursor=$3,updated_at=now() WHERE library_id=$1 AND device_id=$2',[s.libraryID,s.deviceID,snap.cursor,id]);
 await db.query('DELETE FROM sync_snapshots WHERE id=$1',[id]);return {cursor:String(snap.cursor)};
}
export async function nativePull(db:PoolClient,s:AccountScope,after:string,pageSize=200){
 limit(pageSize);await lockLibrary(db,s.libraryID);const st=await state(db,s),h=await head(db,s.libraryID);
 assertCursor(after,h);
 if(!st.initialized)throw new AccessError(409,'sync_snapshot_required');
 if(st.paused)throw new AccessError(409,'sync_paused');
 if(BigInt(after)!==BigInt(st.acknowledged_cursor))throw new AccessError(409,'sync_acknowledgment_required');
 // Include the entire final transaction in the page, even if it exceeds the soft page size.
 let boundary=h.cursor;
 if(BigInt(st.delivered_cursor)>BigInt(after)){
  // Retry the same outstanding page; newer commits cannot invalidate a client's pending acknowledgment.
  boundary=String(st.delivered_cursor);
 }else{
  const edge=(await db.query('SELECT cursor,transaction_id FROM sync_changes WHERE library_id=$1 AND cursor>$2 ORDER BY cursor LIMIT 1 OFFSET $3',[s.libraryID,after,pageSize-1])).rows[0];
  if(edge)boundary=String((await db.query('SELECT max(cursor) AS cursor FROM sync_changes WHERE library_id=$1 AND transaction_id=$2',[s.libraryID,edge.transaction_id])).rows[0].cursor);
 }
 const rows=(await db.query('SELECT cursor::text,transaction_id::text,resource,record_key,revision::text,deleted,payload,changed_at,edit_source FROM sync_changes WHERE library_id=$1 AND cursor>$2 AND cursor<=$3 AND native_visible ORDER BY sync_changes.cursor',[s.libraryID,after,boundary])).rows;
 const transactions:{id:string;changes:any[]}[]=[];
 for(const row of rows){let group=transactions.at(-1);if(!group||group.id!==row.transaction_id){group={id:row.transaction_id,changes:[]};transactions.push(group);}group.changes.push(row);}
 await db.query('UPDATE sync_device_state SET delivered_cursor=greatest(delivered_cursor,$3::bigint),updated_at=now() WHERE library_id=$1 AND device_id=$2',[s.libraryID,s.deviceID,boundary]);
 return {transactions,nextCursor:boundary,hasMore:BigInt(boundary)<BigInt(h.cursor)};
}
export async function acknowledge(db:PoolClient,s:AccountScope,cursor:string){
 await lockLibrary(db,s.libraryID);const st=await state(db,s);assertCursor(cursor,await head(db,s.libraryID));
 if(!st.initialized||BigInt(cursor)<BigInt(st.acknowledged_cursor)||BigInt(cursor)!==BigInt(st.delivered_cursor))throw new AccessError(409,'invalid_acknowledgment');
 await db.query('UPDATE sync_device_state SET acknowledged_cursor=$3,last_success_at=now(),updated_at=now() WHERE library_id=$1 AND device_id=$2',[s.libraryID,s.deviceID,cursor]);return {cursor};
}
export async function externalChanges(db:PoolClient,s:FeedScope,query:{cursor?:string;limit:number}){
 limit(query.limit,1000);await lockLibrary(db,s.libraryID);await db.query('SELECT sync_seed_library($1)',[s.libraryID]);const h=await head(db,s.libraryID);
 const categories=readableCategories(s);
 if(!categories.length)throw new AccessError(403,'insufficient_permission');
 // First request establishes a baseline; historical listing is explicit with a cursor from a prior call.
 if(!query.cursor)return {data:[],nextCursor:encodeCursor(s,h.cursor),hasMore:false};
 const after=decodeCursor(s,query.cursor);assertCursor(after,h);
 const rows=(await db.query('SELECT cursor::text,resource,category,record_key,revision::text,event_kind,created_at FROM sync_changes WHERE library_id=$1 AND (space_id=$2 OR (space_id IS NULL AND category=\'styles\')) AND cursor>$3 AND cursor<=$4 AND category=ANY($5::text[]) AND required_categories<@$5::text[] ORDER BY sync_changes.cursor LIMIT $6',[s.libraryID,s.spaceID,after,h.cursor,categories,query.limit+1])).rows;
 const more=rows.length>query.limit,items=rows.slice(0,query.limit),next=more?items.at(-1).cursor:h.cursor;
 return {data:items.map(r=>({id:eventID(s.libraryID,r.cursor),resource:r.resource,category:r.category,key:r.record_key,revision:r.revision,event:r.event_kind,occurredAt:r.created_at})),nextCursor:encodeCursor(s,next),hasMore:more};
}
// A native operation is a validated, explicit resource command, never arbitrary SQL or a client-provided owner.
const nativePermissions=Object.fromEntries(['documents','blocks','folders','daily_notes','tasks','templates','collections','attachments'].map(k=>[k,'read_write']));
Object.assign(nativePermissions,{styles:'read',tags:'read',search:'read',published_documents:'read'});
function nativeOperationAllowed(k:string){return /^(post|put|patch|delete)_v1_(documents|folders|daily_notes|tasks|templates|collections)(?:_|$)/.test(k)&&!k.includes('_attachments')&&!k.includes('_publication')||k==='post_v1_styles_id_apply';}
export type NativeMutation={id:string;changedAt:string;spaceID:string;operation:string;params:Record<string,string>;body:unknown;base:{resource:string;key:Record<string,string>;revision:string|null}[];identityPlan?:string[];dependsOn?:string[];priority?:'opened'|'task'|'normal'|'asset'};
async function nativeResourceScope(db:PoolClient,s:AccountScope,m:NativeMutation){
 const row=(await db.query('SELECT id,"isArchived" FROM spaces WHERE id=$1 AND "libraryID"=$2',[m.spaceID,s.libraryID])).rows[0];
 const libraryCommand=m.operation.startsWith('native_style_')||m.operation==='native_library_default';
 const spaceCommand=m.operation.startsWith('native_space_');
 if(!libraryCommand&&!spaceCommand&&(!row||row.isArchived))throw new AccessError(404,'space_not_found');
 if(spaceCommand&&m.operation!=='native_space_create'&&!row)throw new AccessError(404,'space_not_found');
 if(m.operation==='native_space_create'&&row)throw new AccessError(409,'space_identity_exists');
 return {spaceID:m.spaceID,libraryID:s.libraryID,ownerKey:s.ownerKey,keyId:'native:'+s.deviceID,connectionId:'native',permissions:nativePermissions};
}
const targetKey=(target:Target)=>target.resource+':'+stable(target.key);
async function receipt(db:PoolClient,s:AccountScope,id:string){
 return (await db.query('SELECT request_digest,result FROM sync_mutations WHERE library_id=$1 AND device_id=$2 AND mutation_id=$3',[s.libraryID,s.deviceID,id])).rows[0];
}
async function checkBases(db:PoolClient,s:AccountScope,m:NativeMutation,clock:EditClock){
 const required=requiredMutationTargets({...m,body:m.body as any});
 if(m.operation.includes('_v1_daily_notes_date')){
  const row=(await db.query('SELECT id FROM documents WHERE "spaceID"=$1 AND "dailyNoteDate"=$2 AND NOT "isTrashed"',[m.spaceID,m.params.date])).rows[0];
  if(row&&m.operation==='put_v1_daily_notes_date'){
   const doc=(await db.query('SELECT revision::text,deleted,payload,changed_at FROM sync_records WHERE library_id=$1 AND resource=$2 AND record_key=jsonb_build_object(\'id\',$3::text)',[s.libraryID,'documents',row.id])).rows[0];
   return {superseded:false,competing:[],existingDailyNote:doc?{id:row.id,revision:doc.revision}:undefined};
  }
  if(row)required.push({resource:'documents',key:{id:row.id}});
  else if(m.operation!=='put_v1_daily_notes_date')throw new AccessError(404,'daily_note_not_found');
  else required.push({resource:'dailyNoteSettings',key:{spaceID:m.spaceID}});
 }
 const bases=new Map(m.base.map(b=>[targetKey(b),b]));
 if(bases.size!==m.base.length)throw new AccessError(422,'duplicate_sync_base');
 for(const target of required)if(!bases.has(targetKey(target)))throw new AccessError(422,'sync_target_base_required');
 const dependents=new Set(m.dependsOn??[]),competing:any[]=[];
 let superseded=false;
 for(const b of m.base){
  const row=(await db.query('SELECT revision::text,deleted,space_id,payload,changed_at,edit_source FROM sync_records WHERE library_id=$1 AND resource=$2 AND record_key=$3::jsonb',[s.libraryID,b.resource,JSON.stringify(b.key)])).rows[0];
  if(row&&row.space_id!==m.spaceID&&!(m.operation==='native_library_default'&&b.resource==='spaces'&&b.key.id===row.space_id)&&!(row.space_id===null&&['documentStyles','librarySpaceDefaults'].includes(b.resource)))throw new AccessError(404,'resource_not_found');
  let expected=b.revision;
  if(expected?.startsWith('after:')){
   const dep=expected.slice(6);if(!dependents.has(dep))throw new AccessError(422,'sync_dependency_required');
   const previous=await receipt(db,s,dep);
   const change=previous?.result?.changes?.find((c:any)=>targetKey(c)===targetKey(b));
   if(!change||change.deleted)throw new AccessError(409,'sync_dependency_target_missing');
   expected=String(change.revision);
  }
  if(row?.deleted||(row?.revision??null)!==expected){
   competing.push({resource:b.resource,key:b.key,expected,current:row??null});
   // An absent target, permanent tombstone, or stale create must not be recreated.
   if(!row||row.deleted||expected===null||chooseConflictOutcome({incoming:clock.changedAt,current:new Date(row.changed_at).toISOString(),stale:true,deleted:row.deleted})==='current')superseded=true;
  }
  // Null is valid only for a known absence (new Space/default/daily settings), never a missing existing target.
  if(required.some(r=>targetKey(r)===targetKey(b))&&expected===null&&!['dailyNoteSettings','librarySpaceDefaults'].includes(b.resource)&&!(m.operation==='native_space_create'&&b.resource==='spaces')&&!(b.key.id===m.params.id&&((m.operation==='native_document_create'&&b.resource==='documents')||(m.operation==='native_style_create'&&b.resource==='documentStyles')||(m.operation==='native_calendar_create'&&b.resource==='calendarEventNotes')||(m.operation==='native_snapshot_create'&&b.resource==='documentSnapshots'))))throw new AccessError(409,'sync_target_missing');
 }
 return {superseded,competing,existingDailyNote:undefined as {id:string;revision:string}|undefined};
}
async function assertIdentityPlan(db:PoolClient,s:AccountScope,ids:string[]|undefined){
 if(!ids?.length)return;
 const row=await db.query("SELECT 1 FROM sync_records WHERE library_id=$1 AND resource=ANY($2::text[]) AND record_key->>'id'=ANY($3::text[]) LIMIT 1",[s.libraryID,['spaces','folders','documents','templates','documentStyles','collections','collectionFields','collectionViews','documentTasks','attachments','calendarEventNotes','documentSnapshots'],ids]);
 if(row.rowCount)throw new AccessError(409,'native_identity_already_used');
}
// Transport bases were validated under the same Library lock. Convert them to the
// resource handler's own revision representation rather than accepting a second, unrelated value.
async function canonicalNativeBody(db:PoolClient,s:Context['s'],m:NativeMutation,services?:DownstreamServices){
 const b:any=m.body&&typeof m.body==='object'&&!Array.isArray(m.body)?{...m.body}:m.body??{};
 if(!b||typeof b!=='object'||Array.isArray(b))return b;
 const op=m.operation,p=m.params;
 const docRev=async(id:string,includeTrashed=false)=>String((await documentRow(db,s,id,includeTrashed)).revision);
 const readRev=async(operation:string)=>{
  const handler=handlers[operation];if(!handler)throw new AccessError(422,'native_revision_adapter_missing');
  const r=await handler.run({db,s,p,q:{},b:{},mutation:false,services});
  if(r?.revision===undefined)throw new AccessError(409,'native_revision_unavailable');return String(r.revision);
 };
 if(op==='patch_v1_documents_id'||op==='delete_v1_documents_id'||op==='post_v1_documents_id_move'||op==='post_v1_documents_id_restore'||op==='post_v1_documents_id_revisions_revisionId_restore')b.revision=await docRev(p.id,op.includes('_restore')||b.permanent===true);
 else if(op.includes('_v1_documents_documentId_blocks'))b.revision=await docRev(p.documentId);
 else if(op==='patch_v1_folders_id'||op==='delete_v1_folders_id'||op==='post_v1_folders_id_move')b.revision=await readRev('get_v1_folders_id');
 else if(op==='patch_v1_daily_notes_date'||op==='delete_v1_daily_notes_date')b.revision=await readRev('get_v1_daily_notes_date');
 else if(op==='put_v1_daily_notes_settings')b.revision=await readRev('get_v1_daily_notes_settings');
 else if(op==='post_v1_tasks'||op==='post_v1_collections'||op==='post_v1_styles_id_apply')b.revision=await docRev(b.documentID);
 else if(op==='patch_v1_templates_id'||op==='delete_v1_templates_id')b.revision=await readRev('get_v1_templates_id');
 else if(op==='post_v1_templates_id_instantiate'&&b.appendToID)b.appendRevision=await docRev(b.appendToID);
 else if(op==='patch_v1_collections_id'||op==='delete_v1_collections_id')b.revision=await readRev('get_v1_collections_id');
 else if(op==='delete_v1_collections_id_entries_itemId')b.revision=await docRev(p.itemId);
 else if(/^(patch|delete)_v1_collections_id_(fields|views|entries)_itemId$/.test(op))b.revision=await readRev(op.replace(/^(patch|delete)/,'get'));
 return b;
}
async function recordOutcome(db:PoolClient,s:AccountScope,m:NativeMutation,result:any){
 const hash=createHash('sha256').update(stable(m)).digest('hex');
 await db.query('INSERT INTO sync_mutations(library_id,device_id,mutation_id,request_digest,result) VALUES($1,$2,$3,$4,$5::jsonb)',[s.libraryID,s.deviceID,m.id,hash,JSON.stringify(result)]);
 await db.query("INSERT INTO sync_operation_state(library_id,device_id,mutation_id,status,attempts) VALUES($1,$2,$3,$4,1) ON CONFLICT(library_id,device_id,mutation_id) DO UPDATE SET status=excluded.status,attempts=sync_operation_state.attempts+1,last_error=NULL,updated_at=now()",[s.libraryID,s.deviceID,m.id,result.status==='superseded'?'superseded':'applied']);
 return result;
}
async function archivedOutcome(db:PoolClient,s:AccountScope,m:NativeMutation,reason:string,current:unknown=[]){
 const clock=await nativeEditClock(db,s,m.id,m.changedAt);
 const versions=[];
 for(const b of m.base){
  const row=(await db.query('SELECT resource,record_key AS key,revision::text,deleted,payload,changed_at FROM sync_records WHERE library_id=$1 AND resource=$2 AND record_key=$3::jsonb AND (space_id=$4 OR (space_id IS NULL AND resource IN (\'documentStyles\',\'librarySpaceDefaults\')))',[s.libraryID,b.resource,JSON.stringify(b.key),m.spaceID])).rows[0];
  if(row)versions.push(row);
 }
 await archiveIntent(db,s,m.id,clock,m,{competing:current,authoritative:versions},reason);
 return recordOutcome(db,s,m,{id:m.id,status:'superseded',resolution:'automatic',reason,cursor:(await head(db,s.libraryID)).cursor,changes:[],authoritative:versions,refreshFromCloud:true});
}
async function executeNative(db:PoolClient,s:AccountScope,m:NativeMutation,services?:DownstreamServices){
 const hash=createHash('sha256').update(stable(m)).digest('hex'),previous=await receipt(db,s,m.id);
 if(previous){if(previous.request_digest!==hash)throw new AccessError(409,'mutation_id_reused');return previous.result;}
 const clock=await nativeEditClock(db,s,m.id,m.changedAt);
 for(const dep of m.dependsOn??[]){
  const prior=await receipt(db,s,dep);
  if(!prior)throw new AccessError(409,'sync_dependency_pending');
  if(prior.result.status==='superseded')throw new AccessError(409,'sync_dependency_superseded');
 }
 const scope=await nativeResourceScope(db,s,m);
 const resolution=await checkBases(db,s,m,clock);
 if(resolution.existingDailyNote){
  const note=resolution.existingDailyNote;
  return recordOutcome(db,s,m,{id:m.id,status:'applied',resolution:'automatic',data:{id:note.id,created:false},cursor:(await head(db,s.libraryID)).cursor,changes:[{resource:'documents',key:{id:note.id},revision:note.revision,deleted:false}]});
 }
 if(resolution.superseded)return archivedOutcome(db,s,m,'newer_committed_version',resolution.competing);
 await assertIdentityPlan(db,s,m.identityPlan);
 const before=(await head(db,s.libraryID)).cursor;
 await setEditClock(db,clock,resolution.competing.length>0);
 if(resolution.competing.length)await archiveIntent(db,s,m.id,clock,m,resolution.competing,'newer_incoming_version');
 const data=await withNativeIdentities(m.identityPlan,async()=>{
  if(m.operation.startsWith('native_'))return runNativeCommand(db,s,scope,m,services);
  if(!nativeOperationAllowed(m.operation)&&m.operation!=='delete_v1_attachments_id')throw new AccessError(422,'native_mutation_not_supported');
  const definition=handlers[m.operation];if(!definition||definition.transport)throw new AccessError(422,'native_mutation_not_supported');
  const b=await canonicalNativeBody(db,scope,m,services);
  const context:Context={db,s:scope,p:m.params,q:{},b:parse(definition.schema,b),mutation:true,services};
  return definition.run(context);
 });
 await setEditClock(db,null);
 const changes=(await db.query('SELECT resource,record_key AS key,revision::text,deleted,changed_at FROM sync_records WHERE library_id=$1 AND cursor>$2 ORDER BY cursor',[s.libraryID,before])).rows;
 return recordOutcome(db,s,m,{id:m.id,status:'applied',...(resolution.competing.length?{resolution:'automatic'}:{}),data,cursor:(await head(db,s.libraryID)).cursor,changes});
}
export async function nativePush(db:PoolClient,s:AccountScope,mutations:NativeMutation[],services?:DownstreamServices,mode:'atomic'|'ordered'='atomic'){
 await lockLibrary(db,s.libraryID);const st=await state(db,s);
 if(st.paused)throw new AccessError(409,'sync_paused');
 if(!st.initialized||BigInt(st.acknowledged_cursor)<BigInt((await head(db,s.libraryID)).retained_after))throw new AccessError(409,'sync_snapshot_required');
 const ordered=orderedMutations(mutations),results:any[]=[];
 // An atomic batch is one database transaction; ordered mode commits only the successful prefix.
 if(mode==='atomic')await db.query('SAVEPOINT sync_batch');
 for(const m of ordered){
  await db.query('SAVEPOINT sync_mutation');
  try{
   const outcome=await executeNative(db,s,m,services);
   if(mode==='atomic'&&outcome.status==='superseded')throw new AccessError(409,'sync_atomic_superseded');
   results.push(outcome);
   await db.query('RELEASE SAVEPOINT sync_mutation');
  }catch(error){
   await db.query('ROLLBACK TO SAVEPOINT sync_mutation');await db.query('RELEASE SAVEPOINT sync_mutation');
   if(mode==='atomic'){await db.query('ROLLBACK TO SAVEPOINT sync_batch');await db.query('RELEASE SAVEPOINT sync_batch');}
   if(!(error instanceof AccessError)){
    const sqlState=(error as {code?:string})?.code;
    if(sqlState==='23505'||sqlState==='23503')error=new AccessError(409,'sync_record_constraint_conflict');
    else if(sqlState==='23514'||sqlState==='22P02')error=new AccessError(422,'invalid_sync_record');
    else throw error;
   }
   const failure=error as AccessError;
   if(failure.code==='sync_atomic_superseded'||automaticConflictCodes.has(failure.code)){
    if(mode==='atomic'){
     const outcomes=[];
     for(const item of ordered){const prior=await receipt(db,s,item.id);if(prior&&prior.request_digest!==createHash('sha256').update(stable(item)).digest('hex'))throw new AccessError(409,'mutation_id_reused');outcomes.push(prior?.result??await archivedOutcome(db,s,item,item.id===m.id?failure.code:'atomic_group_superseded'));}
     return {results:outcomes,headCursor:(await head(db,s.libraryID)).cursor,atomic:true,committed:false,resolution:'automatic'};
    }
    results.push(await archivedOutcome(db,s,m,failure.code));
    continue;
   }
   const status='failed';
   await db.query('INSERT INTO sync_device_errors(library_id,device_id,code) VALUES($1,$2,$3)',[s.libraryID,s.deviceID,failure.code]);
   await db.query("INSERT INTO sync_operation_state(library_id,device_id,mutation_id,status,attempts,last_error) VALUES($1,$2,$3,$4,1,$5) ON CONFLICT(library_id,device_id,mutation_id) DO UPDATE SET status=excluded.status,attempts=sync_operation_state.attempts+1,last_error=excluded.last_error,updated_at=now() WHERE sync_operation_state.status<>'applied'",[s.libraryID,s.deviceID,m.id,status,failure.code]);
   const failed={id:m.id,status,code:failure.code,retryable:failure.status>=500||failure.code==='sync_dependency_pending'||failure.code==='storage_allowance_exceeded'};
   if(mode==='atomic'){
    const outcomes=[];for(const x of ordered){const existing=await receipt(db,s,x.id);outcomes.push(x.id===m.id?failed:existing?.result??{id:x.id,status:'not_applied'});}
    return {results:outcomes,headCursor:(await head(db,s.libraryID)).cursor,atomic:true,committed:false};
   }
   return {results:[...results,failed,...ordered.slice(results.length+1).map(x=>({id:x.id,status:'not_applied'}))],headCursor:(await head(db,s.libraryID)).cursor,atomic:false,committed:true};
  }
 }
 if(mode==='atomic')await db.query('RELEASE SAVEPOINT sync_batch');
 return {results,headCursor:(await head(db,s.libraryID)).cursor,atomic:mode==='atomic',committed:true};
}
export async function syncStatus(db:PoolClient,s:AccountScope){
 await lockLibrary(db,s.libraryID);const st=await state(db,s),h=await head(db,s.libraryID);
 const operations=(await db.query('SELECT mutation_id,status,attempts,last_error,updated_at FROM sync_operation_state WHERE library_id=$1 AND device_id=$2 ORDER BY updated_at DESC LIMIT 100',[s.libraryID,s.deviceID])).rows;
 const transfers=(await db.query('SELECT id,direction,status,attempts,last_error,updated_at FROM sync_asset_transfers WHERE library_id=$1 AND device_id=$2 ORDER BY updated_at DESC LIMIT 100',[s.libraryID,s.deviceID])).rows;
 const errors=(await db.query('SELECT code,created_at FROM sync_device_errors WHERE library_id=$1 AND device_id=$2 ORDER BY id DESC LIMIT 50',[s.libraryID,s.deviceID])).rows;
 const legacyMigrationReceipt=(await db.query("SELECT receipt FROM library_migrations WHERE library_id=$1 AND kind='legacy' AND status='committed' AND receipt->>'status'='applied' AND receipt->>'verified'='true' ORDER BY committed_at,id LIMIT 1",[s.libraryID])).rows[0]?.receipt??null;
 const legacyMigrationCommitted=legacyMigrationReceipt!==null;
 return {legacyMigrationCommitted,legacyMigrationReceipt,initialized:st.initialized,paused:st.paused,lastSuccessAt:st.last_success_at,acknowledgedCursor:String(st.acknowledged_cursor),headCursor:h.cursor,snapshotRequired:!st.initialized||BigInt(st.acknowledged_cursor)<BigInt(h.retained_after),preferences:st.preferences,diagnostics:st.diagnostics,operations,transfers,errors};
}
export async function setSyncPreferences(db:PoolClient,s:AccountScope,input:{paused?:boolean;preferences?:Record<string,unknown>;diagnostics?:Record<string,unknown>}){
 await lockLibrary(db,s.libraryID);await state(db,s);
 await db.query('UPDATE sync_device_state SET paused=coalesce($3,paused),preferences=preferences||coalesce($4::jsonb,\'{}\'::jsonb),diagnostics=diagnostics||coalesce($5::jsonb,\'{}\'::jsonb),updated_at=now() WHERE library_id=$1 AND device_id=$2',[s.libraryID,s.deviceID,input.paused??null,input.preferences?JSON.stringify(input.preferences):null,input.diagnostics?JSON.stringify(input.diagnostics):null]);
 return syncStatus(db,s);
}
export async function compactLibrary(db:PoolClient,libraryID:string){
 await lockLibrary(db,libraryID);
 // Retain complete transactions; remove only the contiguous expired prefix.
 const r=(await db.query("SELECT coalesce((SELECT min(cursor)-1 FROM sync_changes WHERE library_id=$1 AND created_at>=now()-interval '180 days'),(SELECT cursor FROM sync_heads WHERE library_id=$1)) AS boundary",[libraryID])).rows[0];
 let boundary=String(r.boundary??0);
 const group=(await db.query('SELECT min(cursor) AS first FROM sync_changes WHERE library_id=$1 AND transaction_id=(SELECT transaction_id FROM sync_changes WHERE library_id=$1 AND cursor=$2) AND EXISTS(SELECT 1 FROM sync_changes c WHERE c.library_id=$1 AND c.cursor>$2 AND c.transaction_id=sync_changes.transaction_id)',[libraryID,boundary])).rows[0];
 if(group?.first!=null)boundary=(BigInt(group.first)-1n).toString();
 // Protect in-progress snapshots and recently active initialized devices; offline devices older than retention reset.
 const protect=(await db.query("SELECT min(cursor) AS cursor FROM (SELECT cursor FROM sync_snapshots WHERE library_id=$1 AND expires_at>now() UNION ALL SELECT st.acknowledged_cursor FROM sync_device_state st JOIN devices d ON d.id=st.device_id WHERE st.library_id=$1 AND st.initialized AND d.revoked_at IS NULL AND st.last_success_at>now()-interval '7 days') AS checkpoints",[libraryID])).rows[0]?.cursor;
 if(protect!=null&&BigInt(protect)<BigInt(boundary))boundary=String(protect);
 await db.query('DELETE FROM sync_changes WHERE library_id=$1 AND cursor<=$2',[libraryID,boundary]);
 await db.query('UPDATE sync_heads SET retained_after=greatest(retained_after,$2::bigint) WHERE library_id=$1',[libraryID,boundary]);
 await db.query('DELETE FROM sync_snapshots sn WHERE sn.library_id=$1 AND (sn.expires_at<=now() OR EXISTS(SELECT 1 FROM devices d WHERE d.id=sn.device_id AND d.revoked_at IS NOT NULL))',[libraryID]);
 await db.query('UPDATE sync_device_state SET initialized=false WHERE library_id=$1 AND initialized AND acknowledged_cursor<$2',[libraryID,boundary]);
 await db.query("UPDATE sync_asset_transfers SET status='failed',last_error='transfer_interrupted',updated_at=now() WHERE library_id=$1 AND status='pending' AND updated_at<now()-interval '24 hours'",[libraryID]);
 await db.query("DELETE FROM sync_device_errors WHERE library_id=$1 AND created_at<now()-interval '180 days'",[libraryID]);
 // Retain compact per-record tombstone identity and mutation receipts to prevent resurrection/replay;
 // only incremental history is compacted. Receipt lifecycle needs final account deletion handling.
 await db.query("DELETE FROM sync_operation_state WHERE library_id=$1 AND status IN ('applied','superseded') AND updated_at<now()-interval '180 days'",[libraryID]);
 await db.query("DELETE FROM sync_asset_transfers WHERE library_id=$1 AND direction='download' AND status='completed' AND updated_at<now()-interval '180 days'",[libraryID]);
 await db.query("DELETE FROM webhook_deliveries WHERE library_id=$1 AND status IN ('delivered','cancelled','failed') AND created_at<now()-interval '180 days'",[libraryID]);
 return {retainedAfter:boundary};
}
