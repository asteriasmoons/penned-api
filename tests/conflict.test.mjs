import test from 'node:test';
import assert from 'node:assert/strict';
import {compareVersions,normalizeEditTime,chooseConflictOutcome,automaticConflictCodes} from '../dist/conflict-policy.js';
const at='2026-11-26T12:00:00.000Z',later='2026-11-26T12:01:00.000Z',now='2026-11-26T12:02:00.000Z';
test('newer edit wins regardless of arrival order',()=>{
 assert.equal(compareVersions(later,at),1);
 assert.equal(compareVersions(at,later),-1);
 assert.equal(chooseConflictOutcome({incoming:later,current:at,stale:true,deleted:false}),'incoming');
 assert.equal(chooseConflictOutcome({incoming:at,current:later,stale:true,deleted:false}),'current');
});
test('equal timestamps retain current committed version; causally current base can apply',()=>{
 assert.equal(chooseConflictOutcome({incoming:at,current:at,stale:true,deleted:false}),'current');
 assert.equal(chooseConflictOutcome({incoming:at,current:at,stale:false,deleted:false}),'incoming');
});
test('permanent tombstones are not resurrected by late edits',()=>{
 assert.equal(chooseConflictOutcome({incoming:later,current:at,stale:true,deleted:true}),'current');
});
test('future skew cannot reserve a future winning timestamp',()=>{
 assert.equal(normalizeEditTime('2027-01-01T00:00:00.000Z',now),now);
 assert.throws(()=>normalizeEditTime('yesterday',now),{code:'invalid_edit_timestamp'});
});
test('transient infrastructure errors and permission failures are not resolved as data conflicts',()=>{
 assert.equal(automaticConflictCodes.has('stale_occurrence'),true);
 assert.equal(automaticConflictCodes.has('dependent_service_not_ready'),false);
 assert.equal(automaticConflictCodes.has('insufficient_permission'),false);
});
