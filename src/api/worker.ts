import {setTimeout as delay} from 'node:timers/promises';
import {pool} from '../database.js';
import {processNextOperation,hasRegisteredAsyncRoutes} from './routes.js';
import {attachmentServices} from '../attachment-service.js';
import {railwayBucket} from '../attachment-bucket.js';
import {externalChanges} from '../sync-service.js';
import {purgeDocument} from '../sync-purge.js';
// Separate worker entry point. Stage 11 supplies deployment configuration; Stage 12 opens the route gate.
if(!hasRegisteredAsyncRoutes()){await pool.end();throw new Error('No verified asynchronous API routes are enabled');}
const services={...(process.env.BUCKET?attachmentServices(railwayBucket()):{}),readChanges:externalChanges,purgeDocument};
let stopping=false;
process.once('SIGINT',()=>{stopping=true;});
process.once('SIGTERM',()=>{stopping=true;});
try{
 while(!stopping){
  try{if(!await processNextOperation(services))await delay(1000);}
  catch{console.error('API operation worker encountered a transient failure');await delay(2000);}
 }
}finally{await pool.end();}
