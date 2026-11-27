import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedDocumentation,filterDocumentation,renderPostman,renderOpenAPI} from '../dist/documentation-policy.js';
const operation=(operationId,requirements=[],more={})=>({operationId,method:'GET',path:'/v1/'+operationId,group:'Test',summary:operationId,enabled:true,availability:'resource',requirements,...more});
test('scoped documentation never exposes disabled or native-only operations',()=>{
 const items=[operation('read',[{category:'documents',action:'read'}]),operation('native',[],{availability:'native_only'}),operation('disabled',[],{enabled:false})];
 assert.deepEqual(filterDocumentation(items,{documents:'read'}).map(x=>x.operationId),['read']);
});
test('write-only grant cannot receive read examples or resource readback schema',()=>{
 const item=operation('update',[{category:'documents',action:'write'}],{method:'PATCH',readbackRequirements:[{category:'documents',action:'read'}],responseSchema:{type:'object',properties:{data:{type:'object',properties:{title:{type:'string'}}}}},minimalResponseSchema:{type:'object',properties:{data:{type:'object',properties:{id:{type:'string'}}}}}});
 const scoped=filterDocumentation([item],{documents:'write'})[0];
 assert.deepEqual(scoped.responseSchema,item.minimalResponseSchema);
 assert.equal(allowedDocumentation(operation('get',[{category:'documents',action:'read'}]),{documents:'write'}),false);
});
test('conditional operations require a readable feed or an eligible asynchronous operation',()=>{
 assert.equal(allowedDocumentation(operation('feed',[],{scopeRule:'readable_feed'}),{documents:'write'}),false);
 assert.equal(allowedDocumentation(operation('feed',[],{scopeRule:'readable_feed'}),{documents:'read'}),true);
 assert.equal(allowedDocumentation(operation('receipt',[],{scopeRule:'originating_receipt'}),{documents:'read'},false),false);
});
test('filtered exports contain no unauthorized operation IDs or credentials',()=>{
 const items=filterDocumentation([operation('allowed'),operation('hidden',[],{enabled:false})],{});
 for(const result of [renderPostman(items),renderOpenAPI(items)]){
  const data=JSON.stringify(result);
  assert.match(data,/allowed/);assert.doesNotMatch(data,/hidden|pnd_[A-Za-z0-9_-]{43}/);
 }
});
