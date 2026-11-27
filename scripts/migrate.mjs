import pg from 'pg';
import {checkedRelease} from './release-check.mjs';
import {loadMigrationPlan,applyMigrationPlan} from './migration-core.mjs';
// Approval and checksums are validated before constructing a database client.
const {root,manifest}=checkedRelease();
if(!process.argv.includes('--environment'))throw new Error('Migration requires environment release verification');
const plan=loadMigrationPlan(root,manifest);
const checkOnly=process.argv.includes('--check');
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL required');
const client=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:120000});
let connected=false,locked=false;
try{
 await client.connect();connected=true;
 await client.query("SELECT pg_advisory_lock(hashtextextended('penned-schema-migrations',0))");locked=true;
 const result=await applyMigrationPlan({query:(sql,params)=>client.query(sql,params),execute:sql=>client.query(sql)},plan,{checkOnly});
 console.log(checkOnly?'Schema is current':'Approved migration count applied: '+result.applied);
}catch{
 console.error('Schema migration gate failed');process.exitCode=1;
}finally{
 if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended('penned-schema-migrations',0))").catch(()=>{});
 if(connected)await client.end();
}
