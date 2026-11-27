import test from 'node:test';
import assert from 'node:assert/strict';
import {retentionCandidates,backupKeys} from '../dist/infrastructure-retention-policy.js';
const now=Date.parse('2026-11-26T12:00:00Z'),day=86400000;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const row=(n,age,status='verified')=>({id:id(n),status,completed_at:new Date(now-age*day),object_count:'2',manifest_key:'penned-backup/v1/'+id(n)+'/complete.json'});
test('prune only verified backups strictly beyond 30 days; preserve newest verified backup',()=>{
 assert.deepEqual(retentionCandidates([row(1,0.5),row(2,30),row(3,31),row(4,60,'failed'),row(5,45,'running')],now,30,30).map(x=>x.id),[id(3)]);
 assert.deepEqual(retentionCandidates([row(1,31)],now,30,30),[]);
});
test('no pruning without a recent newer verified backup; interrupted pruning resumes',()=>{
 assert.deepEqual(retentionCandidates([row(1,3),row(2,31),row(3,40,'pruning')],now,30,30),[]);
 assert.deepEqual(retentionCandidates([row(1,0.5),row(3,40,'pruning')],now,30,30).map(x=>x.id),[id(3)]);
});
test('deletion enumerates exact archived keys, never a live or arbitrary prefix',()=>{
 assert.deepEqual([...backupKeys(row(1,31))],['penned-backup/v1/'+id(1)+'/complete.json','penned-backup/v1/'+id(1)+'/database.bin','penned-backup/v1/'+id(1)+'/manifest.bin','penned-backup/v1/'+id(1)+'/assets/0','penned-backup/v1/'+id(1)+'/assets/1']);
 for(const bad of [{...row(1,31),id:'../../live'},{...row(1,31),manifest_key:'objects/live'},{...row(1,31),object_count:'-1'}])assert.throws(()=>[...backupKeys(bad)]);
});
