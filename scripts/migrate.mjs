import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import pg from 'pg';
import {checkedRelease} from './release-check.mjs';
const {root,manifest}=checkedRelease();
const checkOnly=process.argv.includes('--check');
const client=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL required');
await client.connect();
let locked=false,transaction=false;
try{
 await client.query("SELECT pg_advisory_lock(hashtextextended('penned-schema-migrations',0))");locked=true;
 if(!checkOnly)await client.query('CREATE TABLE IF NOT EXISTS penned_schema_migrations(id text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
 const prior=await client.query('SELECT id,sha256 FROM penned_schema_migrations ORDER BY id');
 const applied=new Map(prior.rows.map(r=>[r.id,r.sha256]));
 const planned=new Map(manifest.migrations.map(m=>[m.file,m.sha256]));
 for(const [name,digest] of applied)if(planned.get(name)!==digest)throw new Error('Applied schema history differs; rollback or migration plan required');
 for(const m of manifest.migrations){
  if(applied.has(m.file))continue;
  if(checkOnly)throw new Error('Required migration has not completed');
  const sql=readFileSync(join(root,'deployment/migrations',m.file),'utf8');
  // Review SQL is never automatically converted into a production migration.
  // Approved migrations must be reviewed transaction-safe SQL with no top-level
  // transaction control, psql meta commands or destructive unapproved DDL.
  if(/^\s*(?:BEGIN|COMMIT|ROLLBACK|\\)/im.test(sql.replace(/\$([A-Za-z_][A-Za-z_0-9]*)?\$[\s\S]*?\$\1\$/g,''))||/schema\.review\.sql|REVIEW ONLY|DO NOT DEPLOY/i.test(sql))throw new Error('Review or transaction-control SQL is not deployable');
  await client.query('BEGIN');transaction=true;
  await client.query(sql);
  await client.query('INSERT INTO penned_schema_migrations(id,sha256) VALUES($1,$2)',[m.file,m.sha256]);
  await client.query('COMMIT');transaction=false;
 }
 console.log(checkOnly?'Schema is current':'Approved migrations applied');
}catch{
 if(transaction)await client.query('ROLLBACK').catch(()=>{});
 console.error('Schema migration gate failed');process.exitCode=1;
}finally{
 if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended('penned-schema-migrations',0))").catch(()=>{});
 await client.end();
}
