import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePlaygroundTarget,validatePlaygroundOrigin,playgroundOperation} from '../dist/documentation-playground-policy.js';
const op={operationId:'get_v1_documents_id',method:'GET',path:'/v1/documents/{id}',enabled:true,availability:'resource',requirements:[{category:'documents',action:'read'}],group:'Documents',summary:'Read',pathParameters:['id'],queryParameters:['fields']};
const encode=v=>encodeURIComponent(JSON.stringify(v));
test('playground uses only the selected registered operation and current grants',()=>{
 assert.equal(playgroundOperation([op],{documents:'read'},op.operationId).operationId,op.operationId);
 assert.throws(()=>playgroundOperation([op],{documents:'write'},op.operationId));
 assert.throws(()=>playgroundOperation([{...op,enabled:false}],{documents:'read'},op.operationId));
 assert.throws(()=>playgroundOperation([op],{documents:'read'},'internal_account'));
});
test('operation inputs are structured, exact and cannot redirect to other routes',()=>{
 assert.deepEqual(parsePlaygroundTarget(op,encode({parameters:{id:'abc'},query:{fields:'title'}})),{parameters:{id:'abc'},query:{fields:'title'}});
 for(const value of [{parameters:{id:'abc',spaceID:'other'}},{parameters:{}},{parameters:{id:'../account'}},{parameters:{id:'abc'},query:{redirect:'https://example.invalid'}},{parameters:{id:'abc'},url:'/internal/account'}]){
  assert.throws(()=>parsePlaygroundTarget(op,encode(value)));
 }
});
test('execution requires the configured same-origin browser and explicit request marker',()=>{
 assert.doesNotThrow(()=>validatePlaygroundOrigin('https://docs.example.invalid','https://docs.example.invalid','1'));
 assert.throws(()=>validatePlaygroundOrigin('https://docs.example.invalid','https://other.example.invalid','1'));
 assert.throws(()=>validatePlaygroundOrigin('https://docs.example.invalid','https://docs.example.invalid',undefined));
});
