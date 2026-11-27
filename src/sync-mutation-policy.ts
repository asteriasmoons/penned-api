import {AccessError} from './auth/authorization.js';
export type Target={resource:string;key:Record<string,string>};
type Command={operation:string;params:Record<string,string>;body:any;spaceID:string};
export function requiredMutationTargets(m:Command):Target[]{
 const op=m.operation,p=m.params,b=m.body??{},targets:Target[]=[];
 const add=(resource:string,id:string|undefined,key='id')=>{if(typeof id!=='string'||!id)throw new AccessError(422,'invalid_sync_target');targets.push({resource,key:{[key]:id}});};
 if(op.startsWith('native_space_')){add('spaces',m.spaceID);return targets;}
 if(op.startsWith('native_style_')){add('documentStyles',p.id);return targets;}
 if(op.startsWith('native_calendar_')){add('calendarEventNotes',p.id);if(op!=='native_calendar_delete')add('documents',b.documentID);return targets;}
 if(op==='native_library_default'){add('librarySpaceDefaults',p.id,'libraryID');add('spaces',b.spaceID);return targets;}
 if(op==='native_document_create'){add('documents',p.id);if(b.parentDocumentID)add('documents',b.parentDocumentID);if(b.folderID)add('folders',b.folderID);if(b.templateID)add('templates',b.templateID);return targets;}
 if(op.startsWith('native_document_')){add('documents',p.id);if(op.endsWith('_move')){if(b.parentID)add('documents',b.parentID);if(b.folderID)add('folders',b.folderID);}return targets;}
 if(op==='native_collection_select_view'||op==='native_collection_restore_field'){add('collections',p.id);if(op.endsWith('_view'))add('collectionViews',p.itemId);return targets;}
 if(op.startsWith('native_attachment_')){add('attachments',p.id);return targets;}
 if(op==='native_snapshot_create'){add('documentSnapshots',p.id);add('documents',b.documentID);return targets;}
 if(op==='native_snapshot_delete'){add('documentSnapshots',p.id);return targets;}
 if(op==='post_v1_documents'){if(b.parentDocumentID)add('documents',b.parentDocumentID);if(b.folderID)add('folders',b.folderID);return targets;}
 if(op.includes('_v1_documents_')){
  add('documents',p.documentId??p.id);
  if(op.endsWith('_move')||op.endsWith('_duplicate')){if(b.parentID)add('documents',b.parentID);if(b.folderID)add('folders',b.folderID);}
  if(p.revisionId)add('documentSnapshots',p.revisionId);return targets;
 }
 if(op==='post_v1_folders'){if(b.parentFolderID)add('folders',b.parentFolderID);return targets;}
 if(op.includes('_v1_folders_')){add('folders',p.id);if(b.parentID)add('folders',b.parentID);return targets;}
 if(op==='put_v1_daily_notes_settings'){add('dailyNoteSettings',m.spaceID,'spaceID');if(b.templateID)add('templates',b.templateID);return targets;}
 if(op.includes('_v1_daily_notes_date'))return targets; // resolved by civil date against the actual row under the library lock
 if(op==='post_v1_tasks'||op==='post_v1_collections'){add('documents',b.documentID);return targets;}
 if(op.includes('_v1_tasks_')){add('documentTasks',p.id);return targets;}
 if(op==='post_v1_templates')return targets;
 if(op.includes('_v1_templates_')){add('templates',p.id);if(b.parentID)add('documents',b.parentID);if(b.appendToID)add('documents',b.appendToID);if(b.folderID)add('folders',b.folderID);return targets;}
 if(op==='post_v1_styles_id_apply'){add('documents',b.documentID);if(!p.id?.startsWith('theme-'))add('documentStyles',p.id);return targets;}
 if(op.includes('_v1_collections_')){
  add('collections',p.id);
  if(p.itemId){if(op.includes('_fields_'))add('collectionFields',p.itemId);else if(op.includes('_views_'))add('collectionViews',p.itemId);else if(op.includes('_entries_')){add('collectionEntries',p.itemId,'documentID');add('documents',p.itemId);}}
  return targets;
 }
 if(op.includes('_v1_attachments_')){add('attachments',p.id);return targets;}
 throw new AccessError(422,'native_mutation_not_supported');
}
export function orderedMutations<T extends {id:string;dependsOn?:string[];priority?:string}>(items:T[]):T[]{
 const ids=new Set(items.map(m=>m.id));if(ids.size!==items.length)throw new AccessError(422,'duplicate_mutation_id');
 const remaining=new Map(items.map(m=>[m.id,m])),done=new Set<string>(),out:T[]=[];
 const rank=(p:string|undefined)=>p==='opened'?0:p==='task'?1:p==='asset'?3:2;
 while(remaining.size){
  const available=[...remaining.values()].filter(m=>(m.dependsOn??[]).every(d=>!ids.has(d)||done.has(d)));
  if(!available.length)throw new AccessError(422,'cyclic_sync_dependencies');
  available.sort((a,b)=>rank(a.priority)-rank(b.priority));
  const next=available[0];out.push(next);done.add(next.id);remaining.delete(next.id);
 }
 return out;
}
