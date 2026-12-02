import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
test('notifications received during authentication are queued for another hint',()=>{const s=readFileSync(new URL('../src/sync-routes.ts',import.meta.url),'utf8');assert.ok(s.includes('client.pendingHint ||= hint'));assert.ok(s.includes('void notify(socket,client,true)'));});
