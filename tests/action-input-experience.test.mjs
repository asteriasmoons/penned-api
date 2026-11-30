import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

test('friendly action inputs resolve only omitted tokens and preserve existing task and container semantics', async()=>{
 process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/fixture';
 const {resolveActionInputs,resolveDomainInputs}=await import('../dist/automation-integration/action-inputs.js');
 const {createDocument}=await import('../dist/resource-documents.js');
 const {createTask,taskRow,setTaskOccurrence}=await import('../dist/resource-tasks.js');
 const {createFolder}=await import('../dist/resource-folders.js');
 const {pool}=await import('../dist/database.js');
 const db=new PGlite();
 try {
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  await db.query('INSERT INTO libraries(id,"ownerKey","createdAt") VALUES($1,$2,now())',['library','owner']);
  await db.query('INSERT INTO spaces(id,"libraryID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',['space','library','Space']);
  const scope={libraryID:'library',spaceID:'space',permissions:{documents:'read_write',blocks:'read_write',tasks:'read_write',folders:'read_write'}};
  const document=await db.transaction(tx=>createDocument(tx,scope,{title:'Task document',tipTapJSON:{type:'doc',content:[{type:'toggleItem',attrs:{id:'toggle',open:true},content:[{type:'paragraph',content:[{type:'text',text:'Nested'}]}]}]}}));
  const create={documentID:document.id,text:'Sleep',config:{scheduledAt:1800000000,reminderEnabled:false}};
  await db.transaction(tx=>resolveActionInputs(tx,scope,'post_v1_tasks',{},create));
  assert.equal(create.revision,String(document.revision));
  const task=await db.transaction(tx=>createTask(tx,scope,document.id,create.revision,create.text,create.config));
  const complete={};await db.transaction(tx=>resolveActionInputs(tx,scope,'post_v1_tasks_id_complete',{id:task.id},complete));
  assert.equal(complete.occurrenceID,(await taskRow(db,scope,task.id)).metadataJSON.occurrenceID);
  await db.transaction(tx=>setTaskOccurrence(tx,scope,task.id,complete.occurrenceID,'completed'));
  assert.equal((await taskRow(db,scope,task.id)).checked,true);
  const explicit={occurrenceID:'an-explicit-saved-occurrence'};await resolveActionInputs(db,scope,'post_v1_tasks_id_complete',{id:task.id},explicit);assert.equal(explicit.occurrenceID,'an-explicit-saved-occurrence');
  const folder=await db.transaction(tx=>createFolder(tx,scope,{title:'Folder'}));
  const move={};await resolveActionInputs(db,scope,'post_v1_folders_id_move',{id:folder.id},move);assert.equal(typeof move.revision,'string');assert.equal(move.parentID,null);
  const destination={documentID:document.id,parentID:'toggle'};await resolveDomainInputs(db,scope,destination);assert.equal(destination.index,1);
  const block={node:{type:'paragraph',content:[{type:'text',text:'Replacement'}]}};await resolveActionInputs(db,scope,'patch_v1_documents_documentId_blocks_blockId',{blockId:'block'},block);assert.equal(block.node.attrs.id,'block');
 } finally {await db.close();await pool.end();}
});
