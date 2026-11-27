import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { NodeJSON } from './editor/blocks.js';
import { walk } from './resource-content.js';
import { AccessError } from './auth/authorization.js';
import type { ResourceScope } from './resource-scope.js';
export type TaskMetadata={id:string;occurrenceID:string;scheduledAt?:number|null;reminderEnabled:boolean;recurrence?:Record<string,unknown>|null;history:{id:string;scheduledAt?:number|null;completedAt:number;outcome?:string;taskText?:string;timeZoneID?:string}[]};
export type TaskContext={blockID:string;metadata:TaskMetadata;checked:boolean};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function taskContexts(root:NodeJSON):TaskContext[]{
 const out:TaskContext[]=[];
 walk(root,n=>{if(n.type!=='taskItem'||n.attrs?.trackedTask==null)return;
 const m=n.attrs.trackedTask as TaskMetadata;
 if(typeof n.attrs.id!=='string'||!uuid.test(m.id)||!uuid.test(m.occurrenceID)||typeof m.reminderEnabled!=='boolean'||!Array.isArray(m.history)||m.history.some(h=>!uuid.test(h.id)||!Number.isFinite(h.completedAt))||(m.scheduledAt!=null&&!Number.isFinite(m.scheduledAt)))throw new AccessError(422,'invalid_task_metadata');
 out.push({blockID:n.attrs.id,metadata:m,checked:n.attrs.checked===true});
 });return out;
}
export function normalizedTag(name:string){const clean=name.trim().replace(/^#/,'').normalize('NFC');if(!/^[\p{L}\p{M}\p{N}_-]{1,80}$/u.test(clean))throw new AccessError(422,'invalid_tag');return {clean,normalized:clean.toUpperCase().toLowerCase().normalize('NFC')};}
export async function reconcileTags(db:PoolClient,scope:ResourceScope,documentID:string,root:NodeJSON){
 await db.query('DELETE FROM "documentTagOccurrences" WHERE "documentID"=$1',[documentID]);
 await db.query('DELETE FROM "taggedBlocks" WHERE "documentID"=$1',[documentID]);
 let ordinal=0;
 const blocks:{id:string;ordinal:number;runs:{text:string;tagName?:string}[];occurrences:{id:string;name:string}[]}[]=[];
 function visit(n:NodeJSON){
  if(['paragraph','heading','codeBlock'].includes(n.type)&&typeof n.attrs?.id==='string'){
   const runs:{text:string;tagName?:string}[]=[],occurrences:{id:string;name:string}[]=[];
   walk(n,x=>{if(x.type==='text')runs.push({text:x.text??''});else if(x.type==='hardBreak')runs.push({text:'\n'});else if(x.type==='inlineTag'){
    if(typeof x.attrs?.id!=='string'||typeof x.attrs.name!=='string')throw new AccessError(422,'invalid_tag');
    const t=normalizedTag(x.attrs.name);runs.push({text:'#'+t.clean,tagName:t.normalized});occurrences.push({id:x.attrs.id,name:t.clean});
   }});
   if(occurrences.length)blocks.push({id:n.attrs.id,ordinal,runs,occurrences});ordinal++;return;
  }
  for(const child of n.content??[])visit(child);
 }
 visit(root);
 for(const block of blocks){
  await db.query('INSERT INTO "taggedBlocks"("documentID","blockID",ordinal,"runsJSON") VALUES($1,$2,$3,$4::jsonb)',[documentID,block.id,block.ordinal,JSON.stringify(block.runs)]);
  for(const occ of block.occurrences){const t=normalizedTag(occ.name);
   const tag=await db.query('INSERT INTO "documentTagRecords"(id,"spaceID",name,"normalizedName","createdAt") VALUES($1,$2,$3,$4,now()) ON CONFLICT("spaceID","normalizedName") DO UPDATE SET name="documentTagRecords".name RETURNING id',[randomUUID(),scope.spaceID,t.clean,t.normalized]);
   await db.query('INSERT INTO "documentTagOccurrences"("documentID","blockID","occurrenceID","tagID") VALUES($1,$2,$3,$4)',[documentID,block.id,occ.id,tag.rows[0].id]);
  }
 }
 await db.query('DELETE FROM "documentTagRecords" t WHERE t."spaceID"=$1 AND NOT EXISTS(SELECT 1 FROM "documentTagOccurrences" o WHERE o."tagID"=t.id)',[scope.spaceID]);
}
export async function reconcileTaskReferences(db:PoolClient,scope:ResourceScope,documentID:string,root:NodeJSON){
 const previous=await db.query('SELECT "taskID" FROM "documentTaskReferences" WHERE "documentID"=$1',[documentID]);
 const affected=new Set<string>(previous.rows.map(r=>r.taskID));
 await db.query('DELETE FROM "documentTaskReferences" WHERE "documentID"=$1',[documentID]);
 for(const task of taskContexts(root)){
  const m=task.metadata;affected.add(m.id);
  const existing=await db.query('SELECT t.*,d."spaceID",s."libraryID" FROM "documentTasks" t JOIN documents d ON d.id=t."documentID" JOIN spaces s ON s.id=d."spaceID" WHERE t.id=$1',[m.id]);
  if(existing.rowCount){
   const old=existing.rows[0];if(old.libraryID!==scope.libraryID||old.spaceID!==scope.spaceID)throw new AccessError(422,'task_scope_mismatch');
   // Shared changes must go through updateSharedTask; general content saves cannot silently split task state.
   const same=await db.query('SELECT $1::jsonb=$2::jsonb AS same',[JSON.stringify(old.metadataJSON),JSON.stringify(m)]);
   if(!same.rows[0].same||old.checked!==task.checked)throw new AccessError(409,'shared_task_update_required');
  }else{
   await db.query('INSERT INTO "documentTasks"(id,"documentID","blockID","metadataJSON",checked,"scheduledAt",recurring) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)',[m.id,documentID,task.blockID,JSON.stringify(m),task.checked,m.scheduledAt??null,m.recurrence!=null]);
   for(const h of m.history)await db.query('INSERT INTO "taskCompletions"(id,"taskID","scheduledAt","completedAt") VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',[h.id,m.id,h.scheduledAt??null,h.completedAt]);
  }
  await db.query('INSERT INTO "documentTaskReferences"("documentID","blockID","taskID") VALUES($1,$2,$3)',[documentID,task.blockID,m.id]);
 }
 for(const id of affected){
  const refs=await db.query('SELECT r."documentID",r."blockID" FROM "documentTaskReferences" r JOIN documents d ON d.id=r."documentID" WHERE r."taskID"=$1 ORDER BY d."isTrashed",d."isArchived",r."documentID",r."blockID"',[id]);
  if(!refs.rowCount){await db.query('DELETE FROM "taskCompletions" WHERE "taskID"=$1',[id]);await db.query('DELETE FROM "documentTasks" WHERE id=$1',[id]);}
  else{
   const r=refs.rows[0];await db.query('UPDATE "documentTasks" t SET "documentID"=$2,"blockID"=$3 WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM "documentTaskReferences" r WHERE r."taskID"=t.id AND r."documentID"=t."documentID" AND r."blockID"=t."blockID")',[id,r.documentID,r.blockID]);
  }
 }
}
