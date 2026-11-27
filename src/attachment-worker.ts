import {setTimeout as delay} from 'node:timers/promises';
import {railwayBucket} from './attachment-bucket.js';
import {runAttachmentCleanup} from './attachment-cleanup.js';
import {pool,transaction} from './database.js';
import {attachmentTombstone} from './sync-purge.js';
// Runtime cleanup remains gated; permanent tombstones are captured transactionally.
if(process.env.ATTACHMENT_CLEANUP_ENABLED!=='true'){await pool.end();throw new Error('Attachment cleanup release gate is closed');}
const bucket=railwayBucket();let stopping=false;
process.once('SIGTERM',()=>{stopping=true;});process.once('SIGINT',()=>{stopping=true;});
try{
 while(!stopping){
  try{await runAttachmentCleanup(bucket,transaction,attachmentTombstone);}catch{console.error('Attachment cleanup encountered a transient failure');}
  for(let i=0;i<60&&!stopping;i++)await delay(1000);
 }
}finally{await pool.end();}
