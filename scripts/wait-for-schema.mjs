import {setTimeout as delay} from 'node:timers/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {checkedRelease} from './release-check.mjs';
const exec=promisify(execFile);
export async function waitForSchema(check,{attempts=10,pause=()=>delay(3000)}={}){
 if(!Number.isInteger(attempts)||attempts<1||attempts>20)throw new Error('Invalid schema wait attempts');
 let error;
 for(let i=0;i<attempts;i++){
  try{await check();return;}catch(e){error=e;}
  if(i+1<attempts)await pause();
 }
 throw new Error('Schema not ready after bounded checks',{cause:error});
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{
  if(!process.argv.includes('--environment'))throw new Error('Environment release verification required');
  checkedRelease();
  // Backend is the sole migration writer. Each read-only attempt uses its own
  // connection and releases the advisory lock before the next attempt.
  await waitForSchema(()=>exec(process.execPath,[fileURLToPath(new URL('migrate.mjs',import.meta.url)),'--environment','--check'],{timeout:10000,maxBuffer:32768}));
  console.log('Worker schema is current');
 }catch{console.error('Worker schema verification failed');process.exitCode=1;}
}
