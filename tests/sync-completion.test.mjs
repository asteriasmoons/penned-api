import test from 'node:test';
import assert from 'node:assert/strict';
import {withNativeIdentities,newResourceID} from '../dist/sync-identities.js';
import {orderedMutations,requiredMutationTargets} from '../dist/sync-mutation-policy.js';
const a='12345678-1234-4234-8234-123456789abc',b='12345678-1234-4234-8234-123456789abd';
test('offline allocated identities are preserved and cannot be reused or silently dropped',async()=>{
 assert.deepEqual(await withNativeIdentities([a,b],async()=>[newResourceID(),newResourceID()]),[a,b]);
 await assert.rejects(withNativeIdentities([a],async()=>[newResourceID(),newResourceID()]),{code:'native_identity_plan_exhausted'});
 await assert.rejects(withNativeIdentities([a,b],async()=>newResourceID()),{code:'native_identity_plan_unused'});
 await assert.rejects(withNativeIdentities([a,a],async()=>null),{code:'invalid_native_identity_plan'});
});
test('dependent commands follow their prerequisites despite independent priority',()=>{
 const m=(id,dependsOn=[],priority='normal')=>({id,dependsOn,priority});
 assert.deepEqual(orderedMutations([m('child',['parent'],'opened'),m('parent'),m('task',[],'task')]).map(x=>x.id),['task','parent','child']);
 assert.throws(()=>orderedMutations([m('a',['b']),m('b',['a'])]),{code:'cyclic_sync_dependencies'});
});
test('revision targets are derived from command identifiers, not client-selected unrelated bases',()=>{
 assert.deepEqual(requiredMutationTargets({operation:'patch_v1_documents_documentId_blocks_blockId',params:{documentId:'doc',blockId:'block'},body:{},spaceID:'s'}),[{resource:'documents',key:{id:'doc'}}]);
 assert.deepEqual(requiredMutationTargets({operation:'patch_v1_collections_id_fields_itemId',params:{id:'c',itemId:'f'},body:{},spaceID:'s'}),[{resource:'collections',key:{id:'c'}},{resource:'collectionFields',key:{id:'f'}}]);
});
test('native Space creation and document creation require their exact absence bases',()=>{
 assert.deepEqual(requiredMutationTargets({operation:'native_space_create',params:{},body:{},spaceID:'s'}),[{resource:'spaces',key:{id:'s'}}]);
 assert.deepEqual(requiredMutationTargets({operation:'native_document_create',params:{id:'d'},body:{parentDocumentID:'p'},spaceID:'s'}),[{resource:'documents',key:{id:'d'}},{resource:'documents',key:{id:'p'}}]);
});
