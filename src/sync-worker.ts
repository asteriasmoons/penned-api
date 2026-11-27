import {setTimeout as delay} from 'node:timers/promises';
import {pool,transaction} from './database.js';
import {compactLibrary} from './sync-service.js';
import {deliverNextWebhook} from './webhook-service.js';
import {purgeDocument} from './sync-purge.js';
if(process.env.SYNC_WORKER_ENABLED!=='true'){await pool.end();throw new Error('Synchronization worker release gate is closed');}
let stopping=false,lastMaintenance=0;
process.once('SIGTERM',()=>{stopping=true;});process.once('SIGINT',()=>{stopping=true;});
import {syncMaintenance} from './infrastructure-sync-maintenance.js';
try{while(!stopping){try{if(Date.now()-lastMaintenance>3600000){await syncMaintenance();lastMaintenance=Date.now();}if(process.env.CONNECT_ENABLED!=='true'||process.env.WEBHOOK_WORKER_ENABLED!=='true'||!await deliverNextWebhook(transaction))await delay(1000);}catch{console.error('Synchronization worker transient failure');await delay(2000);}}}finally{await pool.end();}
