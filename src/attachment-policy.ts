import {basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import ipaddr from 'ipaddr.js';
import {AccessError} from './auth/authorization.js';
import type {NodeJSON} from './editor/blocks.js';
export const signedUploadTTL=600,signedDownloadTTL=300,retentionDays=30;
export function maximumBytes(){
 const value=Number(process.env.ATTACHMENT_MAX_BYTES??104857600);
 if(!Number.isSafeInteger(value)||value<1||value>5*1024**3)throw new Error('Invalid ATTACHMENT_MAX_BYTES');
 return value;
}
export function validateFileSize(bytes:number,cap:number,remaining:bigint|null){
 if(!Number.isSafeInteger(bytes)||bytes<0||bytes>cap)throw new AccessError(413,'attachment_too_large');
 if(remaining!==null&&BigInt(bytes)>remaining)throw new AccessError(409,'storage_allowance_exceeded');
}
export function safeFilename(value:string){
 const file=basename(value.replace(/\\/g,'/')).normalize('NFC').replace(/[\u0000-\u001f\u007f]/g,'').trim();
 if(!file||file==='.'||file==='..')throw new AccessError(422,'invalid_filename');
 return Array.from(file).slice(0,180).join('');
}
export const newPath=(filename:string)=>randomUUID()+'-'+safeFilename(filename);
export function publicAddress(address:string){
 try{return ipaddr.process(address).range()==='unicast';}catch{return false;}
}
export const attachmentRevision=(row:any)=>String(row.attachmentRevision??row.revision??'1');
export function referencePaths(row:any){return new Set<string>([row.relativePath,row.thumbnailRelativePath].filter((p):p is string=>typeof p==='string'&&p.length>0));}
export function referencesAttachment(n:NodeJSON,row:any){
 const a=n.attrs??{},f=(n.type==='attachment'?a.file:n.type==='plainCallout'?(a.clipSource as any)?.file:null) as any;
 return !!f&&(f.attachmentID===row.id||f.relativePath===row.relativePath)||(['divider','iconCallout','countdown'].includes(n.type)&&referencePaths(row).has(String(a.imagePath??'')));
}
export function replaceAttachmentReferences(root:NodeJSON,old:any,file:Record<string,unknown>){
 const next=structuredClone(root);
 function visit(n:NodeJSON){
  const a=n.attrs??{};
  if(referencesAttachment(n,old)){
   if(n.type==='attachment')a.file={...(a.file as object),...file,previewPath:file.previewPath??null,width:file.width??null,height:file.height??null};
   else if(n.type==='plainCallout')a.clipSource={...(a.clipSource as object),file:{...(a.clipSource as any)?.file,...file,previewPath:file.previewPath??null,width:file.width??null,height:file.height??null}};
   else if(a.imagePath===old.relativePath)a.imagePath=file.relativePath;
   else if(a.imagePath===old.thumbnailRelativePath)a.imagePath=file.previewPath??file.relativePath;
  }
  for(const c of n.content??[])visit(c);
 }
 visit(next);return next;
}
export function removeAttachmentReferences(root:NodeJSON,row:any){
 const saved:{blockID?:unknown;node:NodeJSON;parentID?:unknown;index:number}[]=[];
 const next=structuredClone(root);
 function visit(n:NodeJSON,parent?:NodeJSON,index=0):NodeJSON|null{
  if(referencesAttachment(n,row)){
   saved.push({blockID:n.attrs?.id,node:structuredClone(n),parentID:parent?.attrs?.id,index});
   if(n.type==='attachment')return null;
   if(n.type==='plainCallout'){n.attrs={...n.attrs,clipSource:null};}
   else n.attrs={...n.attrs,imagePath:null};
  }
  if(n.content)n.content=n.content.map((c,i)=>visit(c,n,i)).filter((c):c is NodeJSON=>c!==null);
  if(n.content?.length===0&&['doc','blockquote','plainCallout','toggleItem','taskItem','listItem','tableCell','tableHeader'].includes(n.type))n.content=[{type:'paragraph',attrs:{id:randomUUID()}}];
  return n;
 }
 return {root:visit(next)!,saved};
}
