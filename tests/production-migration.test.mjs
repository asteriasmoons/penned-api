import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {loadMigrationPlan,validateMigrationSQL,applyMigrationPlan} from '../scripts/migration-core.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const sha=s=>createHash('sha256').update(s).digest('hex');
const adapter=db=>({query:(sql,args)=>db.query(sql,args),execute:sql=>db.exec(sql)});
test('initial candidate preserves the reviewed schema body and checksum regardless of release approval',()=>{
 const manifest=JSON.parse(readFileSync(join(root,'deployment/migrations/manifest.json'),'utf8'));
 assert.equal(typeof manifest.approved,'boolean');
 assert.equal(manifest.migrations[0].file,'0001_initial_schema.sql');
 const [plan]=loadMigrationPlan(root,manifest);
 const reviewed=readFileSync(join(root,'database/schema.review.sql'),'utf8');
 const body=reviewed.replace(/^-- REVIEW ONLY:[^\n]*\n\s*BEGIN;\s*/,'').replace(/\s*ROLLBACK;\s*$/,'').trim();
 assert.equal(plan.sql.replace(/^--[^\n]*\n/,'').trim(),body);
 assert.equal(plan.sha256,sha(plan.sql));
});
test('SQL validator permits procedural BEGIN/END, rejects transaction control even after comments',()=>{
 assert.doesNotThrow(()=>validateMigrationSQL("CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM 1; END $$;"));
 assert.doesNotThrow(()=>validateMigrationSQL("CREATE TABLE x (v text DEFAULT 'COMMIT;');"));
 for(const sql of ["BEGIN; CREATE TABLE x(i int);","CREATE TABLE x(i int); COMMIT;","/* comment */ ROLLBACK;","-- comment\nSTART TRANSACTION;","CREATE TABLE x(i int); SAVEPOINT x;","SET TRANSACTION READ ONLY;","\\i other.sql","CREATE TABLE x(i int); /* unfinished"])assert.throws(()=>validateMigrationSQL(sql),undefined,sql);
});
test('manifest rejects tampering, unlisted SQL, and malformed order',()=>{
 const dir=mkdtempSync(join(tmpdir(),'penned-plan-'));
 try{
  const folder=join(dir,'deployment/migrations');mkdirSync(folder,{recursive:true});
  const sql='CREATE TABLE x(i integer);';const name='0001_initial.sql';
  writeFileSync(join(folder,name),sql);
  const manifest={approved:false,migrations:[{file:name,sha256:sha(sql)}]};
  assert.equal(loadMigrationPlan(dir,manifest).length,1);
  assert.throws(()=>loadMigrationPlan(dir,{...manifest,migrations:[{file:name,sha256:'a'.repeat(64)}]}),/checksum/i);
  writeFileSync(join(folder,'0002_extra.sql'),sql);
  assert.throws(()=>loadMigrationPlan(dir,manifest),/unlisted/i);
  assert.throws(()=>loadMigrationPlan(dir,{...manifest,migrations:[{file:'0002_extra.sql',sha256:sha(sql)},{file:name,sha256:sha(sql)}]}),/order/i);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('initial migration creates the full schema, records its checksum, replays safely, and passes integrity checks',async()=>{
 const db=new PGlite();
 try{
  const manifest=JSON.parse(readFileSync(join(root,'deployment/migrations/manifest.json'),'utf8'));
  const plan=loadMigrationPlan(root,manifest);
  await assert.rejects(applyMigrationPlan(adapter(db),plan,{checkOnly:true}),/not completed|history/i);
  const applied=await applyMigrationPlan(adapter(db),plan);
  assert.equal(applied.applied,plan.length);
  assert.equal((await applyMigrationPlan(adapter(db),plan)).applied,0);
  assert.equal((await applyMigrationPlan(adapter(db),plan,{checkOnly:true})).applied,0);
  const tables=(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map(r=>r.tablename);
  for(const t of ['libraries','accounts','documents','attachments','sync_records','sync_device_state','library_migrations','infrastructure_backups','penned_schema_migrations'])assert.ok(tables.includes(t),t);
  const expected=(await db.query('SELECT id,sha256 FROM penned_schema_migrations ORDER BY id')).rows;
  assert.deepEqual(expected,plan.map(m=>({id:m.file,sha256:m.sha256})));
  for(const result of await db.exec(readFileSync(join(root,'database/integrity-checks.sql'),'utf8')))assert.deepEqual(result.rows,[]);
  await db.query("UPDATE penned_schema_migrations SET sha256=$1",['a'.repeat(64)]);
  await assert.rejects(applyMigrationPlan(adapter(db),plan,{checkOnly:true}),/history/i);
 }finally{await db.close();}
});
test('failed initial migration rolls back schema and refuses to initialize a nonempty database',async()=>{
 const db=new PGlite();
 try{
  const sql='CREATE TABLE partial_fixture(i int); SELECT no_such_function();';
  await assert.rejects(applyMigrationPlan(adapter(db),[{file:'0001_initial.sql',sha256:sha(sql),sql}]));
  assert.equal((await db.query("SELECT to_regclass('public.partial_fixture') AS t")).rows[0].t,null);
  await db.exec('CREATE TABLE unrelated(i integer);');
  const good='CREATE TABLE fresh_fixture(i integer);';
  await assert.rejects(applyMigrationPlan(adapter(db),[{file:'0001_initial.sql',sha256:sha(good),sql:good}]),/not empty/i);
  assert.equal((await db.query("SELECT to_regclass('public.fresh_fixture') AS t")).rows[0].t,null);
  assert.notEqual((await db.query("SELECT to_regclass('public.unrelated') AS t")).rows[0].t,null);
 }finally{await db.close();}
});
