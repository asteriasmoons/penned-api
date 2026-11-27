// Database-independent migration control. Production callers must pass the
// release gate and hold the session advisory lock before calling this module.
import {readFileSync,readdirSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const filename=/^[0-9]{4}_[a-z0-9_-]+\.sql$/;
const digest=/^[0-9a-f]{64}$/;

// Extract top-level statement starts while ignoring comments, quoted values,
// identifiers and procedural bodies. This is a defensive check, not a SQL
// security sandbox: only explicitly approved hash-bound migrations are trusted.
export function validateMigrationSQL(sql){
 if(typeof sql!=='string'||!sql.trim()||/schema\.review\.sql|REVIEW ONLY|DO NOT DEPLOY/i.test(sql))throw new Error('Review SQL is not deployable');
 let i=0,statement='',words=[];
 const finish=()=>{
  const start=words.slice(0,3).join(' ');
  if(/^(?:BEGIN|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|START TRANSACTION|PREPARE TRANSACTION|SET TRANSACTION|SET SESSION CHARACTERISTICS|SET CONSTRAINTS)(?: |$)/.test(start))throw new Error('Migration contains transaction control');
  statement='';words=[];
 };
 while(i<sql.length){
  const c=sql[i],next=sql[i+1];
  if(/\s/.test(c)){i++;continue;}
  if(c==='-'&&next==='-'){const end=sql.indexOf('\n',i+2);i=end<0?sql.length:end+1;continue;}
  if(c==='/'&&next==='*'){
   let depth=1;i+=2;
   while(i<sql.length&&depth){if(sql.slice(i,i+2)==='/*'){depth++;i+=2;}else if(sql.slice(i,i+2)==='*/'){depth--;i+=2;}else i++;}
   if(depth)throw new Error('Unclosed SQL comment');continue;
  }
  if(c==='\\')throw new Error('SQL meta commands are not allowed');
  if(c===';'){finish();i++;continue;}
  if(c==="'"||c==='"'){
   const quote=c;const escaped=quote==="'"&&/[eE]/.test(sql[i-1]??'')&&!/[a-zA-Z0-9_$]/.test(sql[i-2]??'');
   let closed=false;i++;
   while(i<sql.length){if(escaped&&sql[i]==='\\'){i+=2;continue;}if(sql[i]===quote){if(sql[i+1]===quote){i+=2;continue;}i++;closed=true;break;}i++;}
   if(!closed)throw new Error('Unclosed SQL quote');statement+='q';continue;
  }
  if(c==='$'){
   const tag=/^\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(sql.slice(i))?.[0];
   if(tag){const end=sql.indexOf(tag,i+tag.length);if(end<0)throw new Error('Unclosed SQL body');i=end+tag.length;statement+='q';continue;}
  }
  const word=/^[a-zA-Z_][a-zA-Z0-9_$]*/.exec(sql.slice(i))?.[0];
  if(word){if(words.length<3)words.push(word.toUpperCase());statement+=word;i+=word.length;}else{statement+=c;i++;}
 }
 if(statement)finish();
}
export function loadMigrationPlan(root,manifest){
 if(!manifest||!Array.isArray(manifest.migrations)||!manifest.migrations.length)throw new Error('Migration manifest is empty');
 const folder=join(root,'deployment/migrations'),names=manifest.migrations.map(m=>m.file);
 if(names.some(n=>typeof n!=='string'||!filename.test(n))||new Set(names).size!==names.length||names.some((n,i)=>i>0&&names[i-1]>=n))throw new Error('Invalid migration order or filename');
 if(readdirSync(folder).some(n=>n.endsWith('.sql')&&!names.includes(n)))throw new Error('Unlisted SQL migration');
 return manifest.migrations.map(m=>{
  const path=join(folder,m.file);
  if(!lstatSync(path).isFile()||!digest.test(m.sha256??''))throw new Error('Invalid migration file or checksum');
  const bytes=readFileSync(path);
  if(sha(bytes)!==m.sha256)throw new Error('Migration checksum mismatch: '+m.file);
  const sql=bytes.toString('utf8');validateMigrationSQL(sql);
  return {file:m.file,sha256:m.sha256,sql};
 });
}
const ledger='public.penned_schema_migrations';
export async function applyMigrationPlan(db,plan,{checkOnly=false}={}){
 if(!Array.isArray(plan)||!plan.length)throw new Error('Empty migration plan');
 const names=plan.map(m=>m.file);
 if(names.some((n,i)=>!filename.test(n)||i>0&&names[i-1]>=n))throw new Error('Invalid migration order');
 for(const m of plan){if(sha(m.sql)!==m.sha256)throw new Error('Migration checksum mismatch');validateMigrationSQL(m.sql);}
 let active=false,applied=0;
 try{
  await db.query('BEGIN');active=true;
  // Use a predictable schema and transaction mode. Never rely on connection defaults.
  await db.query('SET LOCAL search_path TO public, pg_catalog');
  if(checkOnly)await db.query('SET TRANSACTION READ ONLY');
  const exists=(await db.query("SELECT to_regclass('public.penned_schema_migrations') IS NOT NULL AS present")).rows[0].present;
  if(!exists){
   if(checkOnly)throw new Error('Migration history not completed');
   // This first migration is for a dedicated empty database, not an existing app schema.
   const existing=(await db.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S','i','I','c') UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typtype IN ('d','e','r','m') LIMIT 1")).rows;
   if(existing.length)throw new Error('Initial database is not empty');
   await db.query('CREATE TABLE '+ledger+' (id text PRIMARY KEY,sha256 text NOT NULL CHECK (length(sha256)=64),applied_at timestamptz NOT NULL DEFAULT now())');
  }
  const prior=(await db.query('SELECT id,sha256 FROM '+ledger+' ORDER BY id')).rows;
  if(prior.length>plan.length||prior.some((r,i)=>r.id!==plan[i].file||r.sha256!==plan[i].sha256))throw new Error('Applied migration history differs from approved prefix');
  if(checkOnly&&prior.length!==plan.length)throw new Error('Required migration not completed');
  // A ledger with zero rows is only valid when no other public objects exist.
  if(!checkOnly&&exists&&!prior.length){
   const unexpected=(await db.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S','c') AND c.relname<>'penned_schema_migrations' UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' LIMIT 1")).rows;
   if(unexpected.length)throw new Error('Initial database is not empty');
  }
  for(const m of plan.slice(prior.length)){
   await db.execute(m.sql);
   await db.query('INSERT INTO '+ledger+'(id,sha256) VALUES($1,$2)',[m.file,m.sha256]);
   applied++;
  }
  await db.query('COMMIT');active=false;
  return {applied,total:plan.length};
 }catch(error){if(active)await db.query('ROLLBACK').catch(()=>{});throw error;}
}
