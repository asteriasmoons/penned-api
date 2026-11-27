import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {beginSnapshot,snapshotPage,acknowledgeSnapshot,nativePull,acknowledge,externalChanges} from '../dist/sync-service.js';

test('transactional capture, snapshot, acknowledgment and scoped feed remain consistent',async()=>{
 const db=new PGlite();
 try{
  const sql=readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;');
  await db.exec(sql);
  await db.transaction(async tx=>{
   await tx.query('INSERT INTO libraries(id,"ownerKey","createdAt") VALUES($1,$2,now())',['l','owner']);
   await tx.query('INSERT INTO accounts(owner_key,purchase_token) VALUES($1,$2)',['owner',randomUUID()]);
   await tx.query('INSERT INTO devices(id,owner_key,platform) VALUES($1,$2,$3)',['d','owner','ios']);
   for(const id of ['s','other'])await tx.query('INSERT INTO spaces(id,"libraryID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',[id,'l',id]);
  });
  const native={libraryID:'l',ownerKey:'owner',deviceID:'d',sessionID:'fixture'};
  const run=work=>db.transaction(work);
  const snapshot=await run(tx=>beginSnapshot(tx,native));
  const page=await run(tx=>snapshotPage(tx,native,snapshot.snapshotID,'0',500));
  assert.equal(page.hasMore,false);assert.equal(page.items.filter(r=>r.resource==='spaces').length,2);
  await run(tx=>acknowledgeSnapshot(tx,native,snapshot.snapshotID));
  process.env.SYNC_CURSOR_KEY='ab'.repeat(32);
  const scope={libraryID:'l',spaceID:'s',keyId:'k',connectionId:'c',permissions:{folders:'read'}};
  const baseline=await run(tx=>externalChanges(tx,scope,{limit:10}));
  await run(async tx=>{
   for(const [id,space] of [['f1','s'],['f2','other']])await tx.query('INSERT INTO folders(id,"spaceID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',[id,space,id]);
  });
  const pulled=await run(tx=>nativePull(tx,native,snapshot.cursor,1));
  assert.equal(pulled.transactions.length,1);assert.equal(pulled.transactions[0].changes.length,2);
  const retry=await run(tx=>nativePull(tx,native,snapshot.cursor,500));assert.equal(retry.nextCursor,pulled.nextCursor);
  await run(tx=>acknowledge(tx,native,pulled.nextCursor));
  const feed=await run(tx=>externalChanges(tx,scope,{cursor:baseline.nextCursor,limit:10}));
  assert.deepEqual(feed.data.map(r=>r.key.id),['f1']);
  const headBefore=(await db.query("SELECT cursor::text FROM sync_heads WHERE library_id='l'")).rows[0].cursor;
  await assert.rejects(run(async tx=>{await tx.query("UPDATE folders SET title='rolled back' WHERE id='f1'");throw new Error('rollback');}));
  assert.equal((await db.query("SELECT cursor::text FROM sync_heads WHERE library_id='l'")).rows[0].cursor,headBefore);
 }finally{await db.close();}
});

test('snapshot and change pages preserve numeric order across decimal boundaries',async()=>{
 const db=new PGlite();
 try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  const run=fn=>db.transaction(fn);
  await run(async tx=>{
   await tx.query('INSERT INTO libraries(id,"ownerKey","createdAt") VALUES($1,$2,now())',['numeric-l','numeric-owner']);
   await tx.query('INSERT INTO accounts(owner_key,purchase_token) VALUES($1,$2)',['numeric-owner',randomUUID()]);
   await tx.query('INSERT INTO devices(id,owner_key,platform) VALUES($1,$2,$3)',['numeric-device','numeric-owner','ios']);
   await tx.query('INSERT INTO spaces(id,"libraryID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',['numeric-space','numeric-l','Fixture']);
   for(let i=0;i<26;i++)await tx.query('INSERT INTO folders(id,"spaceID",title,"createdAt","updatedAt") VALUES($1,$2,$3,now(),now())',['folder-'+i,'numeric-space','Folder '+i]);
  });
  const s={libraryID:'numeric-l',ownerKey:'numeric-owner',deviceID:'numeric-device',sessionID:'fixture'};
  const snap=await run(q=>beginSnapshot(q,s));let after='0',ordinals=[];
  for(;;){const p=await run(q=>snapshotPage(q,s,snap.snapshotID,after,7));ordinals.push(...p.items.map(x=>Number(x.ordinal)));after=p.nextAfter;if(!p.hasMore)break;}
  assert.deepEqual(ordinals,Array.from({length:Number(snap.itemCount)},(_,i)=>i+1));
  await run(q=>acknowledgeSnapshot(q,s,snap.snapshotID));
  await run(async q=>{for(let i=0;i<90;i++)await q.query('UPDATE folders SET title=$2 WHERE id=$1',['folder-'+(i%26),'Edit '+i]);});
  const page=await run(q=>nativePull(q,s,snap.cursor,500));
  const cursors=page.transactions.flatMap(t=>t.changes.map(x=>BigInt(x.cursor)));
  assert.ok(cursors.length>20);assert.ok(cursors.every((x,i)=>i===0||x>cursors[i-1]));
  await run(q=>acknowledge(q,s,page.nextCursor));
 }finally{await db.close();}
});
