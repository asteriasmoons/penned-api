import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {createHash,randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {migrationManifest,decodeMigrationRow} from '../dist/migration-policy.js';
import {beginMigration,stageMigrationRows,stageMigrationAsset,commitMigration,migrationStatus} from '../dist/migration-service.js';
import {accountLogin,requireAccount} from '../dist/account-service.js';
test('migration stages real fixture records and bytes, verifies manifests, and preserves newer versions',async()=>{
 const db=new PGlite(),dir=mkdtempSync(join(tmpdir(),'penned-migration-test-'));
 const files=new Map();
 const bucket={put:async(key,path)=>{files.set(key,readFileSync(path));},get:async key=>{assert.ok(files.has(key));return Readable.from([files.get(key)]);},remove:async key=>files.delete(key)};
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  const tx=work=>db.transaction(work);
  const login=async subject=>{const s=await tx(db=>accountLogin(db,{provider:'apple',issuer:'https://appleid.apple.com',subject,ownerKey:'apple:'+subject,email:null},{platform:'ios'}));return tx(db=>requireAccount(db,'Bearer '+s.accessToken));};
  const s=await login('migration-fixture'),other=await login('other-fixture');
  const space=(await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[s.libraryID])).rows[0].id;
  const folderID=randomUUID(),attachmentData=Buffer.from('Synthetic attachment content');
  const filePath=join(dir,'fixture.txt');writeFileSync(filePath,attachmentData);
  const sha256=createHash('sha256').update(attachmentData).digest('hex'),asset={path:'fixture.txt',sha256,bytes:attachmentData.length};
  const assetEncoded=Buffer.from(JSON.stringify(asset));
  const file={source:filePath,filename:'fixture.txt',mimeType:'text/plain',sha256,bytes:attachmentData.length,dispose:async()=>{}};
  const build=(title,changedAt)=>decodeMigrationRow(Buffer.from(JSON.stringify({resource:'folders',key:{id:folderID},changedAt,deleted:false,payload:{id:folderID,spaceID:space,parentFolderID:null,title,icon:null,iconColorHex:null,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:changedAt,sortOrder:0}})));
  const latest=build('latest','2026-06-01T00:00:00.000Z');
  const manifest=migrationManifest([latest],[{name:asset.path,encoded:assetEncoded}]),id=randomUUID();
  await tx(db=>beginMigration(db,s,id,manifest));
  await assert.rejects(tx(db=>commitMigration(db,s,bucket,id,manifest)),{code:'migration_manifest_incomplete'});
  await tx(db=>stageMigrationRows(db,s,id,[latest.encoded.toString('base64')]));
  await tx(db=>stageMigrationAsset(db,s,bucket,id,assetEncoded.toString('base64'),file));
  await assert.rejects(tx(db=>migrationStatus(db,other,id)),{code:'migration_not_found'});
  const key=[...files.keys()][0],original=files.get(key);files.set(key,Buffer.from('tampered'));
  await assert.rejects(tx(db=>commitMigration(db,s,bucket,id,manifest)),{code:'migration_checksum_mismatch'});
  files.set(key,original);
  const receipt=await tx(db=>commitMigration(db,s,bucket,id,manifest));assert.equal(receipt.verified,true);assert.equal(receipt.pending,0);assert.equal(receipt.status,'applied');
  assert.deepEqual(await tx(db=>commitMigration(db,s,bucket,id,manifest)),receipt);
  assert.equal((await db.query('SELECT title FROM folders WHERE id=$1',[folderID])).rows[0].title,'latest');
  const older=build('older','2026-05-01T00:00:00.000Z'),olderManifest=migrationManifest([older],[]),olderID=randomUUID();
  await tx(db=>beginMigration(db,s,olderID,olderManifest,'transaction'));
  await tx(db=>stageMigrationRows(db,s,olderID,[older.encoded.toString('base64')],'transaction'));
  const lost=await tx(db=>commitMigration(db,s,bucket,olderID,olderManifest,'transaction'));
  assert.equal(lost.status,'superseded');
  assert.equal((await db.query('SELECT title FROM folders WHERE id=$1',[folderID])).rows[0].title,'latest');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sync_conflict_archive WHERE library_id=$1',[s.libraryID])).rows[0].n,1);
 }finally{await db.close();rmSync(dir,{recursive:true,force:true});}
});

test('first legacy migration preserves source spaces and default instead of untouched account bootstrap',async()=>{
 const db=new PGlite();
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  const tx=work=>db.transaction(work);
  const owner='apple:migrate-default-fixture',subject='migrate-default-fixture';
  const session=await tx(q=>accountLogin(q,{provider:'apple',issuer:'https://appleid.apple.com',subject,ownerKey:owner,email:null},{platform:'ios'}));
  const scope=await tx(q=>requireAccount(q,'Bearer '+session.accessToken));
  const original=(await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[scope.libraryID])).rows[0].id;
  const id=randomUUID(),source=randomUUID(),date='2025-01-01T00:00:00.000Z';
  const rows=[{resource:'spaces',key:{id:source},changedAt:date,deleted:false,payload:{id:source,libraryID:scope.libraryID,title:'Original library',spaceDescription:null,icon:'spaces',iconImageData:null,isArchived:false,createdAt:date,updatedAt:date,sortOrder:0}},{resource:'librarySpaceDefaults',key:{libraryID:scope.libraryID},changedAt:'1970-01-01T00:00:00.000Z',deleted:false,payload:{libraryID:scope.libraryID,spaceID:source}}].map(x=>decodeMigrationRow(Buffer.from(JSON.stringify(x))));
  const manifest=migrationManifest(rows,[]),bucket={};
  await tx(q=>beginMigration(q,scope,id,manifest));
  await tx(q=>stageMigrationRows(q,scope,id,rows.map(x=>x.encoded.toString('base64'))));
  const receipt=await tx(q=>commitMigration(q,scope,bucket,id,manifest));
  assert.equal(receipt.verified,true);
  assert.deepEqual((await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[scope.libraryID])).rows,[{id:source}]);
  assert.equal((await db.query('SELECT "spaceID" FROM "librarySpaceDefaults" WHERE "libraryID"=$1',[scope.libraryID])).rows[0].spaceID,source);
  assert.equal((await db.query('SELECT deleted FROM sync_records WHERE library_id=$1 AND resource=$2 AND record_key=jsonb_build_object($3::text,$4::text)',[scope.libraryID,'spaces','id',original])).rows[0].deleted,true);
  assert.deepEqual(await tx(q=>commitMigration(q,scope,bucket,id,manifest)),receipt);
 }finally{await db.close();}
});

test('native task edits reconcile all shared references atomically and preserve completion history',async()=>{
 const db=new PGlite();
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  const tx=work=>db.transaction(work);
  const login=async(platform,subject='task-native-fixture')=>{
   const session=await tx(q=>accountLogin(q,{provider:'apple',issuer:'https://appleid.apple.com',subject,ownerKey:'apple:'+subject,email:null},{platform}));
   return tx(q=>requireAccount(q,'Bearer '+session.accessToken));
  };
  const a=await login('ios'),b=await login('macos'),other=await login('ios','task-other-fixture');
  const space=(await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[a.libraryID])).rows[0].id;
  const spaceOther=(await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[other.libraryID])).rows[0].id;
  const taskID=randomUUID(),occurrence=randomUUID(),docA=randomUUID(),docB=randomUUID(),docOther=randomUUID(),blockA=randomUUID(),blockB=randomUUID();
  const past='2025-01-01T00:00:00.000Z',times=['2025-01-02','2025-01-03','2025-01-04','2025-01-05','2025-01-06','2025-01-07'].map(x=>x+'T00:00:00.000Z');
  const initial={id:taskID,occurrenceID:occurrence,reminderEnabled:false,history:[]};
  const build=(id,block,metadata,checked,changedAt,spaceID=space)=>{
   const root={type:'doc',content:[{type:'taskList',attrs:{id:'list-'+id},content:[{type:'taskItem',attrs:{id:block,checked,crossed:false,trackedTask:metadata},content:[{type:'paragraph',attrs:{id:'p-'+id},content:[{type:'text',text:'Task'}]}]}]}]};
   return {resource:'documents',key:{id},changedAt,deleted:false,payload:{id,title:'Task document',subtitle:null,icon:null,cover:null,appearanceJSON:null,tipTapJSON:root,plainText:'Task',previewText:'Task',spaceID,folderID:null,parentDocumentID:null,isFavorite:false,isArchived:false,isTrashed:false,trashedAt:null,createdAt:past,updatedAt:changedAt,lastOpenedAt:null,revision:'1',documentSchemaVersion:'1',wordCount:'1',characterCount:'4',estimatedReadingMinutes:'1',sortOrder:0,templateOriginID:null,templateID:null,trashBatchID:null,cardStyleJSON:null,dailyNoteDate:null}};
  };
  const send=async(s,rows,kind='transaction')=>{
   const decoded=rows.map(x=>decodeMigrationRow(Buffer.from(JSON.stringify(x)))),manifest=migrationManifest(decoded,[]),id=randomUUID();
   await tx(q=>beginMigration(q,s,id,manifest,kind));await tx(q=>stageMigrationRows(q,s,id,decoded.map(x=>x.encoded.toString('base64')),kind));
   return tx(q=>commitMigration(q,s,{},id,manifest,kind));
  };
  const completed={...initial,history:[{id:occurrence,completedAt:1735776000,outcome:'completed'}]};
  assert.equal((await send(a,[build(docA,blockA,initial,false,past)],'legacy')).status,'applied');
  const completion={resource:'taskCompletions',key:{id:occurrence},changedAt:times[0],deleted:false,payload:{id:occurrence,taskID,scheduledAt:null,completedAt:1735776000}};
  assert.equal((await send(a,[build(docA,blockA,completed,true,times[0]),completion])).status,'applied');
  const reopened={...completed,occurrenceID:randomUUID()};
  assert.equal((await send(b,[build(docA,blockA,reopened,false,times[1])])).status,'applied');
  assert.equal((await send(a,[build(docB,blockB,reopened,false,times[2])])).status,'applied');
  const scheduled={...reopened,scheduledAt:1736121600,reminderEnabled:true};
  // Incomplete shared edit cannot silently split canonical state.
  await assert.rejects(send(b,[build(docA,blockA,scheduled,false,times[3])]),{code:'shared_task_update_required'});
  assert.equal((await db.query('SELECT "metadataJSON" FROM "documentTasks" WHERE id=$1',[taskID])).rows[0].metadataJSON.reminderEnabled,false);
  assert.equal((await send(b,[build(docA,blockA,scheduled,false,times[3]),build(docB,blockB,scheduled,false,times[3])])).status,'applied');
  const indexed=(await db.query('SELECT "metadataJSON",checked,"scheduledAt" FROM "documentTasks" WHERE id=$1',[taskID])).rows[0];
  assert.deepEqual(indexed.metadataJSON,scheduled);assert.equal(indexed.checked,false);assert.equal(indexed.scheduledAt,scheduled.scheduledAt);
  assert.deepEqual((await db.query('SELECT id,"taskID" FROM "taskCompletions" WHERE "taskID"=$1',[taskID])).rows,[{id:occurrence,taskID}]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM "documentTaskReferences" WHERE "taskID"=$1',[taskID])).rows[0].n,2);
  for(const id of [docA,docB])assert.deepEqual((await db.query('SELECT "tipTapJSON" FROM documents WHERE id=$1',[id])).rows[0].tipTapJSON.content[0].content[0].attrs.trackedTask,scheduled);
  await assert.rejects(send(other,[build(docOther,randomUUID(),scheduled,false,times[4],spaceOther)]),{code:'task_scope_mismatch'});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM documents WHERE id=$1',[docOther])).rows[0].n,0);
  assert.equal((await send(a,[build(docA,blockA,reopened,false,times[1]),build(docB,blockB,reopened,false,times[1])])).status,'superseded');
  const owner=(await db.query('SELECT "documentID" FROM "documentTasks" WHERE id=$1',[taskID])).rows[0].documentID;
  const survivor=owner===docA?docB:docA;
  assert.equal((await send(b,[{resource:'documents',key:{id:owner},changedAt:times[4],deleted:true,payload:null}])).status,'applied');
  assert.equal((await db.query('SELECT "documentID" FROM "documentTasks" WHERE id=$1',[taskID])).rows[0].documentID,survivor);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM "taskCompletions" WHERE "taskID"=$1',[taskID])).rows[0].n,1);
  assert.equal((await send(a,[{resource:'documents',key:{id:survivor},changedAt:times[5],deleted:true,payload:null}])).status,'applied');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM "documentTasks" WHERE id=$1',[taskID])).rows[0].n,0);
 }finally{await db.close();}
});

test('verified legacy cutover is account-wide, not device-local, and excludes native record commits',async()=>{
 const {syncStatus}=await import('../dist/sync-service.js');
 const db=new PGlite();
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  const tx=work=>db.transaction(work);
  const login=async(subject,platform)=>{const session=await tx(q=>accountLogin(q,{provider:'apple',issuer:'https://appleid.apple.com',subject,ownerKey:'apple:'+subject,email:null},{platform}));return tx(q=>requireAccount(q,'Bearer '+session.accessToken));};
  const a=await login('cutover-marker-fixture','ios'),b=await login('cutover-marker-fixture','macos'),other=await login('cutover-marker-other','ios');
  const status=scope=>tx(q=>syncStatus(q,scope));
  const manifest=migrationManifest([],[]);
  assert.equal((await status(a)).legacyMigrationCommitted,false);
  const record=randomUUID();await tx(q=>beginMigration(q,a,record,manifest,'transaction'));await tx(q=>commitMigration(q,a,{},record,manifest,'transaction'));
  assert.equal((await status(b)).legacyMigrationCommitted,false);
  const legacy=randomUUID(),competing=randomUUID();await tx(q=>beginMigration(q,a,legacy,manifest));await tx(q=>beginMigration(q,b,competing,manifest));
  assert.equal((await status(b)).legacyMigrationCommitted,false);
  const verified=await tx(q=>commitMigration(q,a,{},legacy,manifest));
  assert.deepEqual((await status(b)).legacyMigrationReceipt,verified);
  assert.equal((await status(other)).legacyMigrationReceipt,null);
  await assert.rejects(tx(q=>beginMigration(q,b,randomUUID(),manifest)),{code:'legacy_migration_already_committed'});
  await assert.rejects(tx(q=>commitMigration(q,b,{},competing,manifest)),{code:'legacy_migration_already_committed'});
  await assert.rejects(tx(q=>stageMigrationRows(q,b,competing,[])),{code:'legacy_migration_already_committed'});
  assert.deepEqual(await tx(q=>commitMigration(q,a,{},legacy,manifest)),verified);
  assert.equal((await status(a)).legacyMigrationCommitted,true);
  assert.equal((await status(b)).legacyMigrationCommitted,true);
  assert.equal((await status(other)).legacyMigrationCommitted,false);
  assert.equal((await status(await login('cutover-marker-fixture','ios'))).legacyMigrationCommitted,true);
 }finally{await db.close();}
});


test('legacy hard breaks retain authored IDs while modern ID-less breaks remain unchanged',async()=>{
 const {validateContent}=await import('../dist/resource-content.js');
 const content={type:'doc',content:[{type:'paragraph',attrs:{id:'legacy-paragraph'},content:[{type:'text',text:'first'},{type:'hardBreak',attrs:{id:'legacy-line-break',placeholderEnabled:false,placeholderGuidance:null}},{type:'text',text:'second'},{type:'hardBreak'},{type:'text',text:'third'}]}]};
 assert.deepEqual(validateContent(content,true),content);
 const bad=structuredClone(content);bad.content[0].content[1].attrs.id=42;
 assert.throws(()=>validateContent(bad,true),{code:'invalid_block_id'});
 const unknown=structuredClone(content);unknown.content[0].content[1].attrs.unrecognized=true;
 assert.throws(()=>validateContent(unknown,true),{code:'unknown_editor_attribute'});
});


test('historical snapshot import preserves duplicate IDs without relaxing active editor validation',async()=>{
 const {validateContent}=await import('../dist/resource-content.js');
 const root={type:'doc',content:[{type:'paragraph',attrs:{id:'repeated'},content:[{type:'text',text:'first'}]},{type:'paragraph',attrs:{id:'repeated'},content:[{type:'text',text:'second'}]}]};
 assert.throws(()=>validateContent(root,true),{code:'invalid_editor_structure'});
 assert.deepEqual(validateContent(root,true,{historicalSnapshot:true}),root);
 const malformed=structuredClone(root);malformed.content[1].content=[{type:'paragraph',attrs:{id:'nested'}}];
 assert.throws(()=>validateContent(malformed,true,{historicalSnapshot:true}),{code:'invalid_editor_structure'});
});


test('secondary device conditional edits never overwrite a newer cloud record',async()=>{
 const db=new PGlite();
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  const tx=work=>db.transaction(work);
  const login=async platform=>{const s=await tx(q=>accountLogin(q,{provider:'apple',issuer:'https://appleid.apple.com',subject:'adoption-cas',ownerKey:'apple:adoption-cas',email:null},{platform}));return tx(q=>requireAccount(q,'Bearer '+s.accessToken));};
  const a=await login('ios'),b=await login('macos'),space=(await db.query('SELECT id FROM spaces WHERE "libraryID"=$1',[a.libraryID])).rows[0].id;
  const legacy=randomUUID(),empty=migrationManifest([],[]);await tx(q=>beginMigration(q,a,legacy,empty));await tx(q=>commitMigration(q,a,{},legacy,empty));
  const id=randomUUID();const build=(title,date,baseRevision)=>decodeMigrationRow(Buffer.from(JSON.stringify({resource:'folders',key:{id},changedAt:date,deleted:false,payload:{id,spaceID:space,parentFolderID:null,title,icon:null,iconColorHex:null,createdAt:date,updatedAt:date,sortOrder:0},...(baseRevision===undefined?{}:{baseRevision})})));
  const send=async(scope,row)=>{const job=randomUUID(),manifest=migrationManifest([row],[]);await tx(q=>beginMigration(q,scope,job,manifest,'transaction'));await tx(q=>stageMigrationRows(q,scope,job,[row.encoded.toString('base64')],'transaction'));return tx(q=>commitMigration(q,scope,{},job,manifest,'transaction'));};
  const time='2026-01-01T00:00:00.000Z';
  assert.equal((await send(b,build('new local',time,'0'))).status,'applied');
  const revision=async()=>String((await db.query("SELECT revision FROM sync_records WHERE library_id=$1 AND resource='folders' AND record_key=jsonb_build_object('id',$2::text)",[a.libraryID,id])).rows[0].revision);
  const base=await revision();
  assert.equal((await send(a,build('newer cloud','2026-02-01T00:00:00.000Z'))).status,'applied');
  assert.equal((await send(b,build('stale offline','2026-03-01T00:00:00.000Z',base))).status,'superseded');
  assert.equal((await db.query('SELECT title FROM folders WHERE id=$1',[id])).rows[0].title,'newer cloud');
  assert.equal((await send(b,build('safe offline',time,await revision()))).status,'applied');
  assert.equal((await db.query('SELECT title FROM folders WHERE id=$1',[id])).rows[0].title,'safe offline');
 }finally{await db.close();}
});
