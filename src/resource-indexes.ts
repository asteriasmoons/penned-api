import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { NodeJSON } from './editor/blocks.js';
import { walk } from './resource-content.js';
import { AccessError } from './auth/authorization.js';
import { stable } from './api/behavior.js';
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

// Native row batches contain the final versions of every edited task reference.
// Validate the final graph before rebuilding the derived index; do not relax
// the ordinary document API's single-document shared-task checks.
export async function reconcileNativeTaskBatch(db:PoolClient,libraryID:string,documents:{id:string;spaceID:string;tipTapJSON:NodeJSON}[]){
 if(!documents.length)return;
 const changed=new Set(documents.map(d=>d.id));
 const previous=(await db.query('SELECT "documentID","blockID","taskID" FROM "documentTaskReferences" WHERE "documentID"=ANY($1::text[])',[[...changed]])).rows;
 const affected=new Set<string>(previous.map(r=>r.taskID));
 type Reference=TaskContext&{documentID:string;spaceID:string};
 const references=new Map<string,Reference[]>();
 function add(task:TaskContext,documentID:string,spaceID:string){
  affected.add(task.metadata.id);
  const list=references.get(task.metadata.id)??[];
  if(list.some(r=>r.documentID===documentID&&r.blockID===task.blockID))throw new AccessError(422,'invalid_task_metadata');
  list.push({...task,documentID,spaceID});references.set(task.metadata.id,list);
 }
 for(const d of documents)for(const task of taskContexts(d.tipTapJSON))add(task,d.id,d.spaceID);
 if(!affected.size)return;
 const existing=new Map<string,any>();
 for(const id of affected){
  const old=(await db.query('SELECT t.*,d."spaceID",s."libraryID" FROM "documentTasks" t JOIN documents d ON d.id=t."documentID" JOIN spaces s ON s.id=d."spaceID" WHERE t.id=$1',[id])).rows[0];
  if(old&&old.libraryID!==libraryID)throw new AccessError(422,'task_scope_mismatch');
  if(old)existing.set(id,old);
  const others=(await db.query('SELECT r."documentID",r."blockID",d."spaceID",d."tipTapJSON",s."libraryID" FROM "documentTaskReferences" r JOIN documents d ON d.id=r."documentID" JOIN spaces s ON s.id=d."spaceID" WHERE r."taskID"=$1 AND NOT (r."documentID"=ANY($2::text[]))',[id,[...changed]])).rows;
  for(const r of others){
   if(r.libraryID!==libraryID)throw new AccessError(422,'task_scope_mismatch');
   const context=taskContexts(r.tipTapJSON).find(t=>t.metadata.id===id&&t.blockID===r.blockID);
   if(!context)throw new AccessError(409,'task_reference_mismatch');
   add(context,r.documentID,r.spaceID);
  }
  const all=references.get(id)??[],first=all[0];
  if(first&&all.some(r=>r.spaceID!==first.spaceID)||(first&&old&&old.spaceID!==first.spaceID))throw new AccessError(422,'task_scope_mismatch');
  if(first&&all.some(r=>r.checked!==first.checked||stable(r.metadata)!==stable(first.metadata)))throw new AccessError(409,'shared_task_update_required');
  if(first&&new Set(first.metadata.history.map(h=>h.id)).size!==first.metadata.history.length)throw new AccessError(422,'invalid_task_metadata');
 }
 // Remove only obsolete references, not every reference on every edit.
 const desired=new Map<string,string>();
 const refKey=(d:string,b:string)=>JSON.stringify([d,b]);
 for(const [id,refs] of references)for(const r of refs)desired.set(refKey(r.documentID,r.blockID),id);
 for(const r of previous)if(desired.get(refKey(r.documentID,r.blockID))!==r.taskID)
  await db.query('DELETE FROM "documentTaskReferences" WHERE "documentID"=$1 AND "blockID"=$2',[r.documentID,r.blockID]);
 for(const id of affected)if(!references.get(id)?.length&&existing.has(id)){
  await db.query('DELETE FROM "taskCompletions" WHERE "taskID"=$1',[id]);
  await db.query('DELETE FROM "documentTasks" WHERE id=$1',[id]);
 }
 for(const [id,refs] of references){
  const old=existing.get(id),first=refs[0],m=first.metadata;
  refs.sort((a,b)=>a.documentID.localeCompare(b.documentID)||a.blockID.localeCompare(b.blockID));
  const owner=refs.find(r=>r.documentID===old?.documentID&&r.blockID===old?.blockID)??refs[0];
  await db.query('INSERT INTO "documentTasks"(id,"documentID","blockID","metadataJSON",checked,"scheduledAt",recurring) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET "documentID"=excluded."documentID","blockID"=excluded."blockID","metadataJSON"=excluded."metadataJSON",checked=excluded.checked,"scheduledAt"=excluded."scheduledAt",recurring=excluded.recurring',[id,owner.documentID,owner.blockID,JSON.stringify(m),first.checked,m.scheduledAt??null,m.recurrence!=null]);
  await db.query('DELETE FROM "taskCompletions" WHERE "taskID"=$1 AND NOT (id=ANY($2::text[]))',[id,m.history.map(h=>h.id)]);
  for(const h of m.history){
   const r=await db.query('INSERT INTO "taskCompletions"(id,"taskID","scheduledAt","completedAt") VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET "scheduledAt"=excluded."scheduledAt","completedAt"=excluded."completedAt" WHERE "taskCompletions"."taskID"=excluded."taskID" RETURNING id',[h.id,id,h.scheduledAt??null,h.completedAt]);
   if(!r.rowCount)throw new AccessError(422,'task_scope_mismatch');
  }
  for(const r of refs)await db.query('INSERT INTO "documentTaskReferences"("documentID","blockID","taskID") VALUES($1,$2,$3) ON CONFLICT("documentID","blockID") DO UPDATE SET "taskID"=excluded."taskID"',[r.documentID,r.blockID,id]);
 }
}
