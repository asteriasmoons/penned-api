import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFeatureFlags,readPositiveInt} from '../dist/infrastructure-policy.js';
test('public documentation is independent while Connect execution flags remain gated',()=>{
 assert.throws(()=>validateFeatureFlags({CONNECT_PLAYGROUND_ENABLED:'true'}));
 assert.doesNotThrow(()=>validateFeatureFlags({CONNECT_DOCS_ENABLED:'true',CONNECT_ENABLED:'false'}));
 assert.throws(()=>validateFeatureFlags({CONNECT_DOCS_ENABLED:'true',CONNECT_PLAYGROUND_ENABLED:'true',CONNECT_ENABLED:'false'}));
 assert.throws(()=>validateFeatureFlags({CONNECT_DOCS_ENABLED:'false',CONNECT_PLAYGROUND_ENABLED:'true',CONNECT_ENABLED:'true'}));
 assert.throws(()=>validateFeatureFlags({ASYNC_API_WORKER_ENABLED:'true'}));
 assert.throws(()=>validateFeatureFlags({WEBHOOK_WORKER_ENABLED:'true'}));
 assert.doesNotThrow(()=>validateFeatureFlags({ACCOUNT_ENABLED:'true',NATIVE_SYNC_ENABLED:'true',NATIVE_MIGRATION_ENABLED:'true',CONNECT_ENABLED:'false'}));
});
test('numeric settings fail closed rather than silently widening limits',()=>{
 assert.equal(readPositiveInt(undefined,5,1,20),5);
 for(const raw of ['0','-1','1.5','100','abc'])assert.throws(()=>readPositiveInt(raw,5,1,20));
});
