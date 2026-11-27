import {transaction} from './database.js';
import {compactLibrary} from './sync-service.js';
import {purgeDocument} from './sync-purge.js';
const permissions=Object.fromEntries(['documents','blocks','templates','daily_notes','collections','attachments','tasks'].map(c=>[c,'read_write']));
export async function syncMaintenance(){
 const libraries=await transaction(async db=>(await db.query('SELECT id FROM libraries ORDER BY id')).rows.map(r=>r.id as string));
 for(const id of libraries)await transaction(db=>compactLibrary(db,id));
 // A trashed root may only be purged if every descendant is also past retention.
 const candidates=await transaction(async db=>(await db.query("SELECT d.id,d.revision,d.\"spaceID\",s.\"libraryID\" FROM documents d JOIN spaces s ON s.id=d.\"spaceID\" WHERE d.\"isTrashed\" AND d.\"trashedAt\"<now()-interval '30 days' AND NOT EXISTS(SELECT 1 FROM documents p WHERE p.id=d.\"parentDocumentID\" AND p.\"isTrashed\") ORDER BY d.\"trashedAt\" LIMIT 100")).rows);
 for(const d of candidates){
  try{await transaction(async db=>{
   await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['resource:'+d.libraryID]);
   const valid=await db.query("WITH RECURSIVE tree AS (SELECT id,\"isTrashed\",\"trashedAt\",revision FROM documents WHERE id=$1 AND \"spaceID\"=$2 UNION ALL SELECT c.id,c.\"isTrashed\",c.\"trashedAt\",c.revision FROM documents c JOIN tree p ON c.\"parentDocumentID\"=p.id WHERE c.\"spaceID\"=$2) SELECT 1 FROM tree HAVING count(*)>0 AND bool_and(\"isTrashed\" AND \"trashedAt\"<now()-interval '30 days')",[d.id,d.spaceID]);
   if(valid.rowCount)await purgeDocument(db,{libraryID:d.libraryID,spaceID:d.spaceID,permissions},d.id,String(d.revision));
  });}catch{console.error('Expired document purge deferred for reconciliation');}
 }
}
