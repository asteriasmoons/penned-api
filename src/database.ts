import { Pool, type PoolClient } from 'pg';
import {readPositiveInt} from './infrastructure-policy.js';
const connectionString=process.env.DATABASE_URL;
if(!connectionString) throw new Error('DATABASE_URL required');
export const pool=new Pool({connectionString,max:readPositiveInt(process.env.DATABASE_POOL_MAX,5,1,100),connectionTimeoutMillis:5000,idleTimeoutMillis:30000});
export async function transaction<T>(work:(db:PoolClient)=>Promise<T>):Promise<T>{
 const db=await pool.connect(); let discard=false;
 try { await db.query('BEGIN'); const result=await work(db); await db.query('COMMIT'); return result; }
 catch(error){try{await db.query('ROLLBACK');}catch{discard=true;throw error;}throw error;}
 finally{db.release(discard);}
}
