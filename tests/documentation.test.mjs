import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
 const catalog=JSON.parse(readFileSync(new URL('../dist/private-documentation/catalog.json',import.meta.url),'utf8')).operations;
 const document=catalog.find(op=>op.operationId==='get_v1_documents'),folder=catalog.find(op=>op.operationId==='get_v1_folders');
 assert.ok(document);assert.ok(folder);
 const items=filterDocumentation([document,folder,operation('private_fixture_disabled_operation',[],{enabled:false}),operation('private_fixture_native_operation',[],{availability:'native_only'})],{documents:'read',blocks:'read'});
 assert.deepEqual(items.map(op=>op.operationId),['get_v1_documents']);
 const postman=renderPostman(items),openapi=renderOpenAPI(items);
 const requests=postman.item.flatMap(group=>group.item);
 assert.deepEqual(requests.map(item=>({method:item.request.method,url:item.request.url.raw.split('?')[0]})),[{method:'GET',url:'{{baseUrl}}/v1/documents'}]);
 assert.deepEqual(Object.keys(openapi.paths),['/v1/documents']);
 assert.equal(openapi.paths['/v1/documents'].get.operationId,'get_v1_documents');
 for(const result of [postman,openapi]){
  const data=JSON.stringify(result);
  assert.doesNotMatch(data,/get_v1_folders|\/v1\/folders|private_fixture_disabled_operation|private_fixture_native_operation|pnd_[A-Za-z0-9_-]{43}/);
 }
});
