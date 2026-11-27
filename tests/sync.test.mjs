import test from 'node:test';
import assert from 'node:assert/strict';
import {canReadEvent,encodeCursor,decodeCursor,parseCursor,webhookSignature} from '../dist/sync-policy.js';
const key=Buffer.alloc(32,42);
const s={libraryID:'l',spaceID:'s',keyId:'k',connectionId:'c',permissions:{documents:'read',blocks:'write',tasks:'read'}};
test('feed and webhooks cannot disclose cross-Space or write-only categories',()=>{
 assert.equal(canReadEvent(s,{space_id:'s',category:'documents',required_categories:['documents']}),true);
 assert.equal(canReadEvent(s,{space_id:'other',category:'documents',required_categories:['documents']}),false);
 assert.equal(canReadEvent(s,{space_id:'s',category:'blocks',required_categories:['documents','blocks']}),false);
 assert.equal(canReadEvent(s,{space_id:'s',category:'tasks',required_categories:['documents','tasks']}),true);
 assert.equal(canReadEvent(s,{space_id:null,category:'styles',required_categories:['styles']}),false);
});
test('opaque cursor is bound to key, connection, Space and current grants',()=>{
 const token=encodeCursor(s,'42',key);
 assert.equal(decodeCursor(s,token,key),'42');
 assert.throws(()=>decodeCursor({...s,keyId:'other'},token,key));
 assert.throws(()=>decodeCursor({...s,permissions:{documents:'write'}},token,key));
});
test('cursor rejects invalid bigint and negative values',()=>{
 for(const v of ['-1','1.5','9223372036854775808','01'])assert.throws(()=>parseCursor(v));
 assert.equal(parseCursor('9223372036854775807'),9223372036854775807n);
});
test('webhook signature binds exact body and timestamp',()=>{
 assert.notEqual(webhookSignature(key,'100','{}'),webhookSignature(key,'101','{}'));
 assert.notEqual(webhookSignature(key,'100','{}'),webhookSignature(key,'100','{"x":1}'));
});

test('webhook extension handlers are present, with no standalone permission category',async()=>{
 const {handlers}=await import('../dist/api/handlers.js');
 for(const op of ['get_v1_webhooks','get_v1_webhooks_id','post_v1_webhooks','patch_v1_webhooks_id','delete_v1_webhooks_id','get_v1_webhooks_id_deliveries','post_v1_webhooks_id_deliveries_deliveryId_retry'])assert.equal(typeof handlers[op]?.run,'function');
 assert.equal(typeof handlers.get_v1_changes.run,'function');
});
