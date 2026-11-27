import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import type {AccountScope} from './account-service.js';
import {lockLibrary} from './sync-service.js';
import {revokeDevice} from './account-service.js';
// A newly authenticated session for the SAME owner can inherit receipts from a
// former local device. The old session is revoked atomically. No data is transferred
// to another Library and no credentials are revived.
export async function rebindDevice(db:PoolClient,s:AccountScope,previous:string){
 await lockLibrary(db,s.libraryID);
 if(previous===s.deviceID)return {deviceID:s.deviceID,previousDeviceID:previous,snapshotRequired:false};
 const old=(await db.query('SELECT id FROM devices WHERE id=$1 AND owner_key=$2 FOR UPDATE',[previous,s.ownerKey])).rows[0];
 if(!old)throw new AccessError(404,'device_not_found');
 const bound=(await db.query('SELECT new_device_id FROM sync_device_rebindings WHERE library_id=$1 AND old_device_id=$2',[s.libraryID,previous])).rows[0];
 if(bound&&bound.new_device_id!==s.deviceID)throw new AccessError(409,'device_already_rebound');
 if(bound)return {deviceID:s.deviceID,previousDeviceID:previous,snapshotRequired:true};
 // Refuse a receipt ID collision rather than let an unrelated request be acknowledged.
 const mutationCollision=(await db.query('SELECT 1 FROM sync_mutations a JOIN sync_mutations b ON b.library_id=a.library_id AND b.mutation_id=a.mutation_id WHERE a.library_id=$1 AND a.device_id=$2 AND b.device_id=$3 AND a.request_digest<>b.request_digest LIMIT 1',[s.libraryID,previous,s.deviceID])).rowCount;
 const transferCollision=(await db.query('SELECT 1 FROM sync_asset_transfers a JOIN sync_asset_transfers b ON b.library_id=a.library_id AND b.id=a.id WHERE a.library_id=$1 AND a.device_id=$2 AND b.device_id=$3 AND a.request_digest<>b.request_digest LIMIT 1',[s.libraryID,previous,s.deviceID])).rowCount;
 if(mutationCollision||transferCollision)throw new AccessError(409,'device_receipt_collision');
 await revokeDevice(db,s,previous);
 await db.query('INSERT INTO sync_mutations(library_id,device_id,mutation_id,request_digest,result,created_at) SELECT library_id,$3,mutation_id,request_digest,result,created_at FROM sync_mutations WHERE library_id=$1 AND device_id=$2 ON CONFLICT DO NOTHING',[s.libraryID,previous,s.deviceID]);
 await db.query('INSERT INTO sync_asset_transfers(library_id,device_id,id,direction,request_digest,status,attempts,result,last_error,updated_at) SELECT library_id,$3,id,direction,request_digest,status,attempts,result,last_error,updated_at FROM sync_asset_transfers WHERE library_id=$1 AND device_id=$2 ON CONFLICT DO NOTHING',[s.libraryID,previous,s.deviceID]);
 await db.query('INSERT INTO sync_device_rebindings(library_id,old_device_id,new_device_id) VALUES($1,$2,$3)',[s.libraryID,previous,s.deviceID]);
 // Cursor delivery is a session-specific protocol. Do not transfer an outstanding
 // page acknowledgment or snapshot token; a fresh snapshot retains the local outbox.
 await db.query('DELETE FROM sync_snapshots WHERE library_id=$1 AND device_id=$2',[s.libraryID,s.deviceID]);
 await db.query('INSERT INTO sync_device_state(library_id,device_id) VALUES($1,$2) ON CONFLICT(library_id,device_id) DO UPDATE SET initialized=false,acknowledged_cursor=0,delivered_cursor=0,last_snapshot_id=NULL,last_snapshot_cursor=NULL,updated_at=now()',[s.libraryID,s.deviceID]);
 return {deviceID:s.deviceID,previousDeviceID:previous,snapshotRequired:true};
}
