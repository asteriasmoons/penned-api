import {newResourceID} from './sync-identities.js';
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {requireGrant,documentRow,lockSpace,assertRevision,type ResourceScope} from './resource-scope.js';
import {persistContent} from './resource-documents.js';
import {taskContexts,type TaskMetadata} from './resource-indexes.js';
import {walk} from './resource-content.js';
import {nextOccurrence,isFutureOccurrence,validateRule,type RepeatRule} from './resource-recurrence.js';
import type {NodeJSON} from './editor/blocks.js';
import {isPublicContentOperation} from './public-content-boundaries.js';

export async function taskRow(db:PoolClient,s:ResourceScope,id:string){
 const r=await db.query('SELECT t.*,d."spaceID",d.revision FROM "documentTasks" t JOIN documents d ON d.id=t."documentID" WHERE t.id=$1 AND d."spaceID"=$2 AND NOT d."isTrashed" AND NOT d."isArchived" AND d."templateID" IS NULL',[id,s.spaceID]);
 if(!r.rowCount)throw new AccessError(404,'task_not_found');return r.rows[0];
}
export async function listTasks(db:PoolClient,s:ResourceScope){
 requireGrant(s,'tasks','read');
 return (await db.query('SELECT t.* FROM "documentTasks" t JOIN documents d ON d.id=t."documentID" WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" AND d."templateID" IS NULL ORDER BY t."scheduledAt" NULLS LAST,t.id',[s.spaceID])).rows;
}
export async function taskSource(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'tasks','read');requireGrant(s,'documents','read');const task=await taskRow(db,s,id);
 const r=await db.query('WITH RECURSIVE ancestors(id,parent) AS (SELECT id,"parentDocumentID" FROM documents WHERE id=$1 AND "spaceID"=$2 UNION SELECT d.id,d."parentDocumentID" FROM documents d JOIN ancestors a ON d.id=a.parent WHERE d."spaceID"=$2) SELECT id FROM ancestors WHERE parent IS NULL',[task.documentID,s.spaceID]);
 const doc=await documentRow(db,s,task.documentID);
 return {taskID:id,documentID:task.documentID,blockID:task.blockID,parentDocumentID:doc.parentDocumentID,rootDocumentID:r.rows[0]?.id??doc.id};
}
export async function listOccurrences(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'tasks','read');const task=await taskRow(db,s,id),m=task.metadataJSON as TaskMetadata;
 return {taskID:id,current:{id:m.occurrenceID,scheduledAt:m.scheduledAt??null,checked:task.checked},history:m.history};
}
export type TaskConfig={scheduledAt?:number|null;reminderEnabled?:boolean;recurrence?:RepeatRule|null};
function configure(previous:TaskMetadata,input:TaskConfig):TaskMetadata {
 const next:TaskMetadata={...previous};
 if('scheduledAt'in input)next.scheduledAt=input.scheduledAt;
 if('reminderEnabled'in input)next.reminderEnabled=input.reminderEnabled===true;
 if('recurrence'in input)next.recurrence=input.recurrence?{...validateRule(input.recurrence)}:null;
 if(next.scheduledAt!=null&&!Number.isFinite(next.scheduledAt)||next.recurrence&&next.scheduledAt==null||next.reminderEnabled&&next.scheduledAt==null)throw new AccessError(422,'invalid_task_schedule');
 if(next.scheduledAt!==previous.scheduledAt)next.occurrenceID=newResourceID();
 return next;
}
export async function createTask(db:PoolClient,s:ResourceScope,documentID:string,revision:string,text:string,input:TaskConfig,existingBlockID?:string){
 requireGrant(s,'tasks','write');requireGrant(s,'documents','write');await lockSpace(db,s);
 const doc=await documentRow(db,s,documentID,false,true);assertRevision(doc,revision);
 if(doc.isArchived)throw new AccessError(422,'document_unavailable');
 const metadata=configure({id:newResourceID(),occurrenceID:newResourceID(),reminderEnabled:false,history:[]},input),body:NodeJSON=structuredClone(doc.tipTapJSON);
 let blockID=existingBlockID??newResourceID();
 if(existingBlockID){
  let target:NodeJSON|undefined;walk(body,n=>{if(n.type==='taskItem'&&n.attrs?.id===existingBlockID)target=n;});
  if(!target||target.attrs?.trackedTask)throw new AccessError(409,'task_block_unavailable');
  target.attrs={...target.attrs,id:blockID,trackedTask:metadata,checked:target.attrs?.checked===true};
 }else{
  const paragraph:NodeJSON={type:'paragraph',attrs:{id:newResourceID()},...(text?{content:[{type:'text',text}]}:{})};
  const item:NodeJSON={type:'taskItem',attrs:{id:blockID,trackedTask:metadata,checked:false,crossed:false},content:[paragraph]};
  body.content??=[];body.content.push({type:'taskList',attrs:{id:newResourceID()},content:[item]});
 }
 const result=await persistContent(db,s,doc,body);return {id:metadata.id,documentID,blockID,revision:result.revision};
}
async function referenceDocuments(db:PoolClient,s:ResourceScope,id:string){
 const r=await db.query('SELECT DISTINCT d.* FROM "documentTaskReferences" r JOIN documents d ON d.id=r."documentID" JOIN spaces p ON p.id=d."spaceID" WHERE r."taskID"=$1 ORDER BY d.id',[id]);
 if(!r.rowCount)throw new AccessError(409,'task_reference_missing');
 for(const d of r.rows)if(d.spaceID!==s.spaceID)throw new AccessError(403,'shared_task_cross_space');
 return r.rows;
}
async function applySharedTask(db:PoolClient,s:ResourceScope,task:any,next:TaskMetadata,checked:boolean){
 const docs=await referenceDocuments(db,s,task.id);
 await db.query('UPDATE "documentTasks" SET "metadataJSON"=$2::jsonb,checked=$3,"scheduledAt"=$4,recurring=$5 WHERE id=$1',[task.id,JSON.stringify(next),checked,next.scheduledAt??null,next.recurrence!=null]);
 await db.query('DELETE FROM "taskCompletions" WHERE "taskID"=$1',[task.id]);
 for(const h of next.history)await db.query('INSERT INTO "taskCompletions"(id,"taskID","scheduledAt","completedAt") VALUES($1,$2,$3,$4)',[h.id,task.id,h.scheduledAt??null,h.completedAt]);
 const changes=[];
 for(const doc of docs){const body:NodeJSON=structuredClone(doc.tipTapJSON);let changed=false;
  walk(body,n=>{if(n.type==='taskItem'&&(n.attrs?.trackedTask as TaskMetadata|undefined)?.id===task.id){n.attrs={...n.attrs,trackedTask:next,checked,crossed:false};changed=true;}});
  if(!changed)throw new AccessError(409,'task_reference_mismatch');
  changes.push(await persistContent(db,s,doc,body,{reconcileTasks:false,skipReferences:true}));
 }
 return {id:task.id,occurrenceID:next.occurrenceID,documents:changes.map(d=>({id:d.id,revision:d.revision}))};
}
export async function configureTask(db:PoolClient,s:ResourceScope,id:string,expectedOccurrenceID:string,input:TaskConfig){
 requireGrant(s,'tasks','write');requireGrant(s,'documents','write');await lockSpace(db,s);const row=await taskRow(db,s,id),old=row.metadataJSON as TaskMetadata;
 if(old.occurrenceID!==expectedOccurrenceID)throw new AccessError(409,'stale_occurrence');
 const next=configure(old,input);
 if(isPublicContentOperation()&&JSON.stringify(next)===JSON.stringify(old))return {id,occurrenceID:old.occurrenceID,documents:[]};
 return applySharedTask(db,s,row,next,row.checked);
}
function textForTask(root:NodeJSON,blockID:string){
 let result='';const collect=(n:NodeJSON):string=>n.type==='taskList'?'':n.type==='inlineTag'?'#'+String(n.attrs?.name??''):n.text??(n.content??[]).map(collect).join(' ');
 walk(root,n=>{if(n.type==='taskItem'&&n.attrs?.id===blockID)result=collect(n).trim();});return result;
}
export async function setTaskOccurrence(db:PoolClient,s:ResourceScope,id:string,occurrenceID:string,outcome:'completed'|'skipped'|'reopen',now=Date.now()/1000){
 requireGrant(s,'tasks','write');requireGrant(s,'documents','write');await lockSpace(db,s);const row=await taskRow(db,s,id),old=row.metadataJSON as TaskMetadata,next=structuredClone(old);
 const recurrence=old.recurrence as RepeatRule|undefined|null;let checked=row.checked;
 if(isPublicContentOperation()&&outcome!=='reopen'){
  const recorded=old.history.find(h=>h.id===occurrenceID);
  if(recorded){if((recorded.outcome??'completed')!==outcome)throw new AccessError(409,'occurrence_already_resolved');return {id,occurrenceID:old.occurrenceID,documents:[]};}
 }
 if(outcome==='reopen'){
  if(old.occurrenceID!==occurrenceID)throw new AccessError(409,'stale_occurrence');
  if(next.history.some(h=>h.id===occurrenceID))next.occurrenceID=newResourceID();checked=false;
 }else{
  const source=await documentRow(db,s,row.documentID),text=textForTask(source.tipTapJSON,row.blockID);
  if(occurrenceID!==old.occurrenceID){
   const match=/^scheduled:(-?\d+(?:\.\d+)?)$/.exec(occurrenceID),requested=match?Number(match[1]):NaN;
   if(!recurrence||old.scheduledAt==null||next.history.some(h=>h.scheduledAt===requested)||!isFutureOccurrence(recurrence,old.scheduledAt,requested))throw new AccessError(409,'stale_occurrence');
   next.history.push({id:newResourceID(),scheduledAt:requested,completedAt:now,outcome,taskText:text,timeZoneID:recurrence.timeZoneID});checked=false;
  }else if(!next.history.some(h=>h.id===occurrenceID)){
   next.history.push({id:occurrenceID,scheduledAt:old.scheduledAt??null,completedAt:now,outcome,taskText:text,timeZoneID:recurrence?.timeZoneID});
   if(recurrence){
    if(old.scheduledAt==null)throw new AccessError(422,'invalid_task_schedule');let scheduled=nextOccurrence(recurrence,old.scheduledAt),count=0;
    while(next.history.some(h=>h.scheduledAt===scheduled)){if(++count>10000)throw new AccessError(422,'invalid_task_schedule');scheduled=nextOccurrence(recurrence,scheduled);}
    next.scheduledAt=scheduled;next.occurrenceID=newResourceID();checked=false;
   }else checked=true;
  }else return {id,occurrenceID:next.occurrenceID,documents:[]};
 }
 return applySharedTask(db,s,row,next,checked);
}
export async function deleteTask(db:PoolClient,s:ResourceScope,id:string,expectedOccurrenceID:string){
 requireGrant(s,'tasks','write');requireGrant(s,'documents','write');await lockSpace(db,s);const row=await taskRow(db,s,id);
 if(row.metadataJSON.occurrenceID!==expectedOccurrenceID)throw new AccessError(409,'stale_occurrence');
 const docs=await referenceDocuments(db,s,id);
 for(const doc of docs){const body:NodeJSON=structuredClone(doc.tipTapJSON);walk(body,n=>{if(n.type==='taskItem'&&(n.attrs?.trackedTask as TaskMetadata|undefined)?.id===id)n.attrs={...n.attrs,trackedTask:null};});await persistContent(db,s,doc,body,{reconcileTasks:false,skipReferences:true});}
 await db.query('DELETE FROM "documentTaskReferences" WHERE "taskID"=$1',[id]);await db.query('DELETE FROM "taskCompletions" WHERE "taskID"=$1',[id]);await db.query('DELETE FROM "documentTasks" WHERE id=$1',[id]);return {id,deleted:true};
}
