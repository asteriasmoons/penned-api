import type {PoolClient} from 'pg';
import type {AccountScope} from './account-service.js';
import {normalizeEditTime} from './conflict-policy.js';
export type EditClock={changedAt:string;source:string};
export async function nativeEditClock(db:PoolClient,s:AccountScope,id:string,changedAt:string):Promise<EditClock>{
 const now=(await db.query('SELECT clock_timestamp() AS now')).rows[0].now;
 return {changedAt:normalizeEditTime(changedAt,new Date(now).toISOString()),source:'native:'+s.deviceID+':'+id};
}
export async function setEditClock(db:PoolClient,clock:EditClock|null,archive=false){
 await db.query("SELECT set_config('penned.edit_time',$1,true),set_config('penned.edit_source',$2,true),set_config('penned.archive_conflict',$3,true)",[clock?.changedAt??'',clock?.source??'',archive?'on':'']);
}
// Private durable archive. No conflict-management routes, no UI, no automatic duplicate documents.
export async function archiveIntent(db:PoolClient,s:AccountScope,id:string,clock:EditClock,intent:unknown,current:unknown,reason:string){
 await db.query('INSERT INTO sync_conflict_archive(library_id,device_id,mutation_id,changed_at,intent,current_versions,reason) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) ON CONFLICT(library_id,device_id,mutation_id) DO NOTHING',[s.libraryID,s.deviceID,id,clock.changedAt,JSON.stringify(intent),JSON.stringify(current),reason]);
 await db.query('SELECT sync_pin_conflict_assets($1,$2::jsonb)',[s.libraryID,JSON.stringify({intent,current})]);
}
