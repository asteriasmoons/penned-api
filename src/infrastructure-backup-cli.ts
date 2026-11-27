import {verifyBackup} from './infrastructure-backup.js';
import {pool} from './database.js';
try{
 const [id,output]=process.argv.slice(2);
 if(!id)throw new Error('Backup ID required');
 const result=await verifyBackup(id,output);
 console.log(JSON.stringify(result));
}catch{console.error('Backup verification failed');process.exitCode=1;}
finally{await pool.end();}
