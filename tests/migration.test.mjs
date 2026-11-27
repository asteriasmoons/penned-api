import test from 'node:test';
import assert from 'node:assert/strict';
import {migrationManifest,decodeMigrationRow,chooseMigrationVersion} from '../dist/migration-policy.js';
const older='2026-11-25T12:00:00.000Z', newer='2026-11-26T12:00:00.000Z';
test('older incoming legacy edit cannot overwrite newer server state',()=>{
 assert.equal(chooseMigrationVersion(newer,older,false),true);
 assert.equal(chooseMigrationVersion(older,newer,false),false);
 assert.equal(chooseMigrationVersion(newer,older,true),false);
});
test('manifest is independent of staging batch order and detects tampering',()=>{
 const a={name:'a',encoded:Buffer.from('a')}, b={name:'b',encoded:Buffer.from('b')};
 assert.deepEqual(migrationManifest([a,b],[]),migrationManifest([b,a],[]));
 assert.notDeepEqual(migrationManifest([a,b],[]),migrationManifest([a,{...b,encoded:Buffer.from('c')}],[]));
});
test('reject arbitrary table and mismatched identity before SQL execution',()=>{
 const row={resource:'accounts',key:{id:'x'},changedAt:newer,deleted:false,payload:{id:'x'}};
 assert.throws(()=>decodeMigrationRow(Buffer.from(JSON.stringify(row))));
 assert.throws(()=>decodeMigrationRow(Buffer.from(JSON.stringify({...row,resource:'spaces',payload:{id:'other'}}))));
});
