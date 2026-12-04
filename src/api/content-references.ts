import type {Context} from './handlers.js';
import type {NodeJSON} from '../editor/blocks.js';
import {walk} from '../resource-content.js';
import {attachmentRow,publicAttachment} from '../attachment-service.js';
import {requireGrant} from '../resource-scope.js';
import {taskRow} from '../resource-tasks.js';
import {collectionRow} from '../resource-collections.js';
import {PublicContentError} from '../public-content.js';

// Public file IDs are resolved only inside the already-authorized transaction.
// No storage path is accepted as a new public reference or returned in a public read.
export async function resolvePublicReferences(c:Context,input:NodeJSON,previous?:NodeJSON){
 const root=structuredClone(input),old=new Map<string,NodeJSON>(),oldPaths=new Set<string>();
 if(previous)walk(previous,n=>{if(typeof n.attrs?.id==='string')old.set(n.attrs.id,n);if(typeof n.attrs?.imagePath==='string')oldPaths.add(n.attrs.imagePath);});
 const files=new Map<string,any>();
 const file=async(id:string)=>{
  if(!files.has(id)){
   const row=await attachmentRow(c.db,c.s,id,false,true),attachment=publicAttachment(row);
   if(!('file' in attachment))throw new PublicContentError('invalid_attachment_reference','Choose an existing, available attachment from the connected Space.','attachmentID');
   files.set(id,{row,file:attachment.file});
  }
  return files.get(id);
 };
 const pending:NodeJSON[]=[];walk(root,n=>pending.push(n));
 for(const n of pending){
  const a:any=n.attrs??{},saved:any=typeof a.id==='string'?old.get(a.id)?.attrs:undefined;
  if(n.type==='attachment'&&a.file?.attachmentID&&!a.file.relativePath)a.file=saved?.file?.attachmentID===a.file.attachmentID?structuredClone(saved.file):(await file(a.file.attachmentID)).file;
  if(n.type==='attachment'&&a.displayMode&&a.displayMode!=='auto'&&a.displayMode!==saved?.displayMode){
   const modes:Record<string,string[]>={image:['inline','fullWidth','card'],pdf:['preview','card'],video:['player','card'],audio:['player','card'],file:['card']};
   if(!(modes[a.file?.kind]??modes.file).includes(a.displayMode))throw new PublicContentError('invalid_file_display','Choose a display mode supported by this kind of file.','display');
  }
  if(n.type==='plainCallout'&&a.clipSource?.file?.attachmentID&&!a.clipSource.file.relativePath)a.clipSource.file=saved?.clipSource?.file?.attachmentID===a.clipSource.file.attachmentID?structuredClone(saved.clipSource.file):(await file(a.clipSource.file.attachmentID)).file;
  if(n.type==='divider'&&typeof a.imagePath==='string'&&!oldPaths.has(a.imagePath)){
   if(saved?.imagePath){const row=(await c.db.query('SELECT a."relativePath" FROM attachments a JOIN documents d ON d.id=a."documentID" WHERE a.id=$1 AND d."spaceID"=$2',[a.imagePath,c.s.spaceID])).rows[0];if(row?.relativePath===saved.imagePath){a.imagePath=saved.imagePath;continue;}}
   const resolved=await file(a.imagePath);
   if(!String(resolved.row.mimeType??'').toLowerCase().startsWith('image/'))throw new PublicContentError('image_required','Choose an uploaded image for this setting.','imageID');
   a.imagePath=resolved.row.relativePath;
  }
  if(n.type==='collection'&&a.collectionID){
   const row=await collectionRow(c.db,c.s,a.collectionID);
   if(a.documentID&&a.documentID!==row.documentID)throw new PublicContentError('invalid_collection_reference','Use the collection ID returned by Penned; its owning document is resolved automatically.','documentID');
   a.documentID=row.documentID;
  }
  if(n.type==='taskItem'&&a.trackedTask?.id){
   if(saved?.trackedTask?.id===a.trackedTask.id){
    if((a.checked??false)!==(saved.checked??false))throw new PublicContentError('task_completion_required','Complete or reopen this tracked task with the task operation so its schedule and other references stay consistent.','checked');
    a.trackedTask=structuredClone(saved.trackedTask);
   }else{
    requireGrant(c.s,'tasks','write');const task=await taskRow(c.db,c.s,a.trackedTask.id);a.trackedTask=structuredClone(task.metadataJSON);a.checked=task.checked;
   }
  }
 }
 return root;
}

export async function publicReferenceView(c:Context,input:NodeJSON){
 const root=structuredClone(input),paths=new Set<string>();
 walk(root,n=>{if(n.type==='divider'&&typeof n.attrs?.imagePath==='string'){if(n.attrs.imagePath)paths.add(n.attrs.imagePath);else n.attrs.imagePath=null;}const a:any=n.attrs??{};for(const file of [n.type==='attachment'?a.file:null,n.type==='plainCallout'?a.clipSource?.file:null])if(file?.relativePath&&!file.attachmentID)paths.add(file.relativePath);});
 if(!paths.size)return root;
 const rows=(await c.db.query('SELECT a.id,a."relativePath" FROM attachments a JOIN documents d ON d.id=a."documentID" JOIN spaces s ON s.id=d."spaceID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE d."spaceID"=$1 AND s."libraryID"=$2 AND NOT d."isTrashed" AND NOT d."isArchived" AND l.deleted_at IS NULL AND a."relativePath"=ANY($3::text[])',[c.s.spaceID,c.s.libraryID,[...paths]])).rows;
 const ids=new Map<string,string>(rows.map(r=>[r.relativePath,r.id]));
 walk(root,n=>{
  if(n.type==='divider'&&typeof n.attrs?.imagePath==='string'){
   const id=ids.get(n.attrs.imagePath);if(!id)throw new PublicContentError('attachment_registration_required','An image in this content needs an attachment record before it can be returned as a public file reference.');n.attrs.imagePath=id;
  }
  const a:any=n.attrs??{};for(const file of [n.type==='attachment'?a.file:null,n.type==='plainCallout'?a.clipSource?.file:null])if(file?.relativePath&&!file.attachmentID){const id=ids.get(file.relativePath);if(!id)throw new PublicContentError('attachment_registration_required','A file in this content needs an attachment record before it can be returned as a public reference.');file.attachmentID=id;}
 });
 return root;
}
