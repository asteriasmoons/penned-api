import test from 'node:test';
import assert from 'node:assert/strict';
import {listResult,selected,acknowledgment,fingerprint,checkRevision,rowRevision,parse,idempotent} from '../dist/api/behavior.js';
import {handlers} from '../dist/api/handlers.js';
test('list defaults to all results up to safety cap; explicit pagination is optional',()=>{
 const rows=Array.from({length:1100},(_,i)=>({id:String(i),title:'item'}));
 assert.equal(listResult(rows,{},['title']).data.length,1000);
 assert.equal(listResult(rows,{},['title']).pagination.hasMore,true);
 assert.deepEqual(listResult(rows,{limit:'2',offset:'1'},['title']).data,rows.slice(1,3));
});
test('field projection never creates unavailable fields',()=>{
 assert.deepEqual(selected({id:'d',title:'a'},'id,secret'),{id:'d'});
});
test('filters and sorting apply before pagination',()=>{
 const rows=[{id:'1',title:'z',folderID:'a'},{id:'2',title:'b',folderID:'a'},{id:'3',title:'a',folderID:'b'}];
 assert.deepEqual(listResult(rows,{folderID:'a',sort:'title',limit:'1'},['folderID','title']).data,[rows[1]]);
});
test('write-only acknowledgments do not reveal content or history',()=>{
 assert.deepEqual(acknowledgment({id:'d',revision:'1',title:'secret',tipTapJSON:{},history:[1]}),{status:'success',id:'d',revision:'1'});
});
test('stable fingerprint rejects stale non-numeric revision',()=>{
 const row={id:'f',title:'test'};
 assert.equal(fingerprint({b:2,a:1}),fingerprint({a:1,b:2}));
 assert.doesNotThrow(()=>checkRevision(row,rowRevision(row)));
 assert.throws(()=>checkRevision({...row,title:'updated'},rowRevision(row)),{code:'stale_revision'});
});
test('schema rejects client-supplied scope and missing destructive revision',()=>{
 assert.throws(()=>parse(handlers.post_v1_documents.schema,{title:'a',spaceID:'other'}),{code:'invalid_request_schema'});
 assert.throws(()=>parse(handlers.delete_v1_documents_id.schema,{}),{code:'invalid_request_schema'});
});
test('style list exposes only discovery metadata and application requires revision',async()=>{
 const db={query:async()=>({rows:[{id:'s',title:'Saved',styleJSON:{secret:true},fingerprint:'private'}]})};
 const c={db,s:{libraryID:'l',permissions:{styles:'read'}},p:{},q:{},b:{}};
 const rows=await handlers.get_v1_styles.run(c);
 assert.deepEqual(rows[0],{id:'s',title:'Saved',isBuiltIn:false});
 assert.throws(()=>parse(handlers.post_v1_styles_id_apply.schema,{documentID:'d'}),{code:'invalid_request_schema'});
});
test('complex write requires idempotency key before work',async()=>{
 let called=false;
 await assert.rejects(idempotent({},'k','op',undefined,{}, {},true,async()=>{called=true;}),{code:'idempotency_key_required'});
 assert.equal(called,false);
});
test('attachment routes have handlers; publishing and synchronization remain downstream',()=>{
 for(const op of ['get_v1_attachments','get_v1_attachments_id','post_v1_attachments','patch_v1_attachments_id','delete_v1_attachments_id','post_v1_documents_id_attachments','get_v1_attachments_id_content','get_v1_attachments_id_thumbnail','get_v1_documents_id_attachments'])assert.equal(typeof handlers[op]?.run,'function',op);
 for(const op of ['get_v1_documents_id_publication'])assert.ok(handlers[op]?.dependency,op);
 assert.equal(typeof handlers.get_v1_changes.run,'function');
});
test('permanent deletion is explicit, with no silent default',()=>{
 const schema=handlers.delete_v1_documents_id.schema;
 assert.equal(parse(schema,{revision:'1'}).permanent,undefined);
 assert.equal(parse(schema,{revision:'1',permanent:true}).permanent,true);
});
