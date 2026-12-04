import {z} from 'zod';
import type {Context,Definition} from './handlers.js';
import {AccessError} from '../auth/authorization.js';
import {documentRow,lockSpace,permitted,requireGrant} from '../resource-scope.js';
import {indexBlocks,type NodeJSON} from '../editor/blocks.js';
import {rev,nullableID,title,checkRevision} from './behavior.js';
import {contentFormats,decodePublicContent,decodePublicBlock,encodePublicContent,PublicContentError,type ContentFormat} from '../public-content.js';
import {resolvePublicReferences,publicReferenceView} from './content-references.js';
import {installResourceTranslation} from './resource-translation.js';
import * as D from '../resource-documents.js';
import * as T from '../resource-templates.js';
import {editBlocks} from '../resource-content.js';
import {newResourceID} from '../sync-identities.js';

const formatSchema=z.enum(contentFormats);
const contentValue=z.union([z.string().max(1_000_000),z.array(z.unknown()).max(10000)]);
const contentFields={format:formatSchema,content:contentValue};
const publicDraft=z.object({title:title.optional(),folderID:nullableID.optional(),parentDocumentID:nullableID.optional(),...contentFields}).strict();
const publicDocumentChange=z.object({revision:rev,title:title.optional(),isFavorite:z.boolean().optional(),...contentFields}).strict();
const publicInsert=z.union([
 z.object({revision:rev.optional(),parentID:nullableID.optional(),index:z.number().int().nonnegative().optional(),...contentFields}).strict(),
 z.object({revision:rev.optional(),parentID:nullableID.optional(),index:z.number().int().nonnegative().optional(),block:z.unknown()}).strict().refine(value=>value.block!==undefined)
]);
const publicBlockChange=z.object({revision:rev,block:z.unknown()}).strict().refine(value=>value.block!==undefined);
const isPublic=(body:any)=>body&&typeof body==='object'&&(Object.hasOwn(body,'format')||Object.hasOwn(body,'block'));
function requestedFormat(c:Context):ContentFormat|undefined{
 const value=c.q.format??(isPublic(c.b)?c.b.format??'blocks':undefined);
 if(value===undefined)return;
 const parsed=formatSchema.safeParse(value);
 if(!parsed.success)throw new PublicContentError('unsupported_content_format','Choose text, markdown or blocks.','format');
 return parsed.data;
}
async function documentResult(c:Context,row:any){
 const format=requestedFormat(c);if(!format)return row;
 if(row.templateID)requireGrant(c.s,'templates','read');if(row.dailyNoteDate)requireGrant(c.s,'daily_notes','read');
 const result=Object.fromEntries(['id','title','folderID','parentDocumentID','createdAt','updatedAt','revision','isFavorite','dailyNoteDate'].filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
 if(row.tipTapJSON&&permitted(c.s,'blocks','read'))Object.assign(result,{format,simplified:format!=='blocks',content:encodePublicContent(format==='blocks'?await publicReferenceView(c,row.tipTapJSON):row.tipTapJSON,format)});
 return result;
}
async function blockResult(c:Context,row:any){
 if(row.node?.type==='linkedCalendarEvent')throw new AccessError(404,'block_not_found');
 const format=requestedFormat(c);if(!format)return row;
 const root:NodeJSON={type:'doc',content:[row.node]};
 const content=encodePublicContent(format==='blocks'?await publicReferenceView(c,root):root,format);
 const block=Array.isArray(content)?content[0]:undefined;
 return {id:row.id,documentID:row.documentID,parentID:row.parentBlockId??null,index:row.index,format,simplified:format!=='blocks',...(block?{type:block.type,block}:{content})};
}
function addReadFormat(definition:Definition,projection:(c:Context,value:any)=>any){
 const run=definition.run;
 definition.queries=[...new Set([...(definition.queries??[]),'format'])];
 definition.run=async c=>{
  const format=requestedFormat(c);
  if(format)requireGrant(c.s,'blocks','read');
  const result=await run(c);return format?projection(c,result):result;
 };
}
function addReadback(definition:Definition,projection:(c:Context,value:any)=>any){
 const readback=definition.readback;
 if(readback)definition.readback=async c=>{
  const row=await readback(c);
  // A successful write must not roll back because a richer readback cannot be
  // rendered. Short acknowledgments remain useful even for legacy-rich pages.
  if(!requestedFormat(c))return row;
  try{return await projection(c,row);}catch(error){
   if(!(error instanceof PublicContentError))throw error;
   return {id:row.id,documentID:row.documentID,revision:row.revision,contentAvailable:false,contentError:{code:error.code,message:error.publicMessage}};
  }
 };
}
const translatedContext=(c:Context,body:Record<string,unknown>):Context=>({...c,b:body});
const withoutContent=(body:Record<string,unknown>)=>Object.fromEntries(Object.entries(body).filter(([key])=>key!=='format'&&key!=='content'&&key!=='block'));
function contentWriteAccess(c:Context,row:any){if(row.isArchived)throw new AccessError(404,'document_not_found');requireGrant(c.s,'documents','write');requireGrant(c.s,'blocks','write');if(row.templateID)requireGrant(c.s,'templates','write');if(row.dailyNoteDate)requireGrant(c.s,'daily_notes','write');}
function replacementEdit(root:NodeJSON,id:string,node:NodeJSON):{kind:'replace';id:string;node:NodeJSON}{
 const target=indexBlocks(root).find(block=>block.id===id);if(!target)throw new AccessError(404,'block_not_found');
 const at=(path:number[])=>path.reduce((n,index)=>n.content![index],root),old=at(target.path);
 if(old.type===node.type)return {kind:'replace',id,node};
 if(!['tableCell','tableHeader'].includes(old.type)||!['tableCell','tableHeader'].includes(node.type))throw new PublicContentError('invalid_public_content','Keep the selected block type.');
 for(let depth=target.path.length-1;depth>0;depth--){
  const path=target.path.slice(0,depth),table=at(path);if(table.type!=='table'||typeof table.attrs?.id!=='string')continue;
  const replacement=structuredClone(table),relative=target.path.slice(depth);let parent=replacement;
  for(const index of relative.slice(0,-1))parent=parent.content![index];parent.content![relative.at(-1)!]=node;
  return {kind:'replace',id:table.attrs.id,node:replacement};
 }
 throw new PublicContentError('invalid_public_content','A table cell must belong to a table.');
}

// Installed once on the existing handlers. Authorization, idempotency, async
// dispatch and persistence keep their existing boundaries. No IDs are allocated
// by request validation; conversion occurs inside the accepted write operation.
export function installContentTranslation(handlers:Record<string,Definition>){
 for(const operation of ['get_v1_documents_id','get_v1_daily_notes_date'])addReadFormat(handlers[operation],documentResult);
 for(const operation of ['get_v1_documents_documentId_blocks','get_v1_documents_documentId_blocks_tree','get_v1_templates_id_blocks'])addReadFormat(handlers[operation],(c,rows)=>Promise.all(rows.filter((row:any)=>row.node?.type!=='linkedCalendarEvent').map((row:any)=>blockResult(c,row))));
 addReadFormat(handlers.get_v1_documents_documentId_blocks_blockId,blockResult);

 const create=handlers.post_v1_documents,createRun=create.run;
 const attachPage=async(c:Context,draft:any)=>{
  if(!c.b.parentDocumentID)return draft;
  requireGrant(c.s,'blocks','write');const parent=await documentRow(c.db,c.s,c.b.parentDocumentID,false,true);
  if(indexBlocks(parent.tipTapJSON).some(b=>b.type==='pageReference'&&b.path.reduce((n:any,i:number)=>n.content[i],parent.tipTapJSON).attrs?.documentID===draft.id))return draft;
  const pageBlockID=newResourceID();
  const saved=await D.mutateBlocks(c.db,c.s,parent.id,String(parent.revision),[{kind:'insert',parentID:null,index:parent.tipTapJSON.content?.length??0,node:{type:'pageReference',attrs:{id:pageBlockID,documentID:draft.id}}}]);
  return {...draft,pageBlockID,parentDocumentID:parent.id,parentRevision:String(saved.revision)};
 };
 create.schema=z.union([publicDraft,create.schema]);
 create.run=async c=>{
  if(!isPublic(c.b))return createRun(c);
  const body={...withoutContent(c.b),tipTapJSON:await resolvePublicReferences(c,decodePublicContent(c.b.format,c.b.content))};
  if(c.b.parentDocumentID){
   await lockSpace(c.db,c.s);const parent=await documentRow(c.db,c.s,c.b.parentDocumentID);
   if(parent.templateID||parent.dailyNoteDate||await D.allowsComponents(c.db,c.s,parent)){
    if(parent.templateID){requireGrant(c.s,'templates','write');if((await T.templateRow(c.db,c.s,parent.templateID)).isBuiltIn)throw new AccessError(403,'immutable_template');}
    else requireGrant(c.s,'daily_notes','write');
    requireGrant(c.s,'blocks','write');const draft=await D.createDocument(c.db,c.s,{title:c.b.title,folderID:c.b.folderID,parentDocumentID:c.b.parentDocumentID});
    return attachPage(c,{...draft,...await D.saveDocumentBody(c.db,c.s,draft.id,String(draft.revision),body.tipTapJSON)});
   }
  }
  return attachPage(c,await createRun(translatedContext(c,body)));
 };
 const createReadback=create.readback!;
 create.readback=async c=>isPublic(c.b)?documentRow(c.db,c.s,c.p.id):createReadback(c);
 addReadback(create,documentResult);

 const change=handlers.patch_v1_documents_id,changeRun=change.run;
 change.schema=z.union([publicDocumentChange,change.schema]);
 change.run=async c=>{
  if(!isPublic(c.b))return changeRun(c);
  await lockSpace(c.db,c.s);
  const existing=await documentRow(c.db,c.s,c.p.id,false,true);
  contentWriteAccess(c,existing);
  checkRevision(existing,c.b.revision);
  const body={...withoutContent(c.b),tipTapJSON:await resolvePublicReferences(c,decodePublicContent(c.b.format,c.b.content,existing.tipTapJSON),existing.tipTapJSON)};
  if(existing.templateID||existing.dailyNoteDate){
   if(existing.templateID){requireGrant(c.s,'templates','write');if((await T.templateRow(c.db,c.s,existing.templateID)).isBuiltIn)throw new AccessError(403,'immutable_template');}
   if(existing.dailyNoteDate)requireGrant(c.s,'daily_notes','write');
   let result=await D.saveDocumentBody(c.db,c.s,existing.id,c.b.revision,body.tipTapJSON);
   if(c.b.title!==undefined||c.b.isFavorite!==undefined)result=await D.updateDocumentMetadata(c.db,c.s,existing.id,String(result.revision),c.b);
   return result;
  }
  return changeRun(translatedContext(c,body));
 };
 const changeReadback=change.readback!;
 change.readback=async c=>isPublic(c.b)?documentRow(c.db,c.s,c.p.id):changeReadback(c);
 addReadback(change,documentResult);

 const insert=handlers.post_v1_documents_documentId_blocks,insertRun=insert.run;
 insert.schema=z.union([publicInsert,insert.schema]);
 insert.run=async c=>{
  if(!isPublic(c.b))return insertRun(c);
  const draft=Object.hasOwn(c.b,'block')?{type:'doc',content:[decodePublicBlock(c.b.block)]}:decodePublicContent(c.b.format,c.b.content);
  const nodes=(await resolvePublicReferences(c,draft)).content!;
  {
   await lockSpace(c.db,c.s);const doc=await documentRow(c.db,c.s,c.p.documentId,false,true);
   if(doc.isArchived)throw new AccessError(404,'document_not_found');if(doc.templateID)requireGrant(c.s,'templates','write');if(doc.dailyNoteDate)requireGrant(c.s,'daily_notes','write');
   const parent=c.b.parentID?indexBlocks(doc.tipTapJSON).find(b=>b.id===c.b.parentID):undefined;
   if(c.b.parentID&&!parent)throw new AccessError(404,'block_not_found');
   const container=parent?parent.path.reduce((n:any,i:number)=>n.content[i],doc.tipTapJSON):doc.tipTapJSON;
   const expected=c.b.revision??(c.b.index===undefined?String(doc.revision):undefined);if(!expected)throw new AccessError(428,'revision_required');checkRevision(doc,expected);
   const index=c.b.index??(container.content??[]).length,before=new Set(indexBlocks(doc.tipTapJSON).map(b=>b.id));
   const result=await D.mutateBlocks(c.db,c.s,doc.id,expected,nodes.map((node,offset)=>({kind:'insert' as const,parentID:c.b.parentID??null,index:index+offset,node})));
   const next=await documentRow(c.db,c.s,doc.id),created=indexBlocks(next.tipTapJSON).filter(b=>!before.has(b.id)),added=created.map(b=>b.id);
   return {...result,documentID:doc.id,...(added.length?{blockID:added[0],blockIDs:added,createdBlocks:created.map(b=>({id:b.id,parentID:b.parentBlockId}))}:{})};
  }
 };
 addReadback(insert,blockResult);

 const replace=handlers.patch_v1_documents_documentId_blocks_blockId,replaceRun=replace.run;
 replace.schema=z.union([publicBlockChange,replace.schema]);
 replace.run=async c=>{
  if(!isPublic(c.b))return replaceRun(c);
  await lockSpace(c.db,c.s);
  const document=await documentRow(c.db,c.s,c.p.documentId,false,true);
  contentWriteAccess(c,document);
  checkRevision(document,c.b.revision);
  const target=indexBlocks(document.tipTapJSON).find(block=>block.id===c.p.blockId);
  if(!target)throw new AccessError(404,'block_not_found');
  const existing=target.path.reduce((node,index)=>node.content![index],document.tipTapJSON as NodeJSON);
  const resolved=await resolvePublicReferences(c,{type:'doc',content:[decodePublicBlock(c.b.block,existing)]},document.tipTapJSON);
  if(resolved.content![0].type!==existing.type){const edit=replacementEdit(document.tipTapJSON,c.p.blockId,resolved.content![0]);return {...await D.mutateBlocks(c.db,c.s,document.id,c.b.revision,[edit]),documentID:document.id,blockID:c.p.blockId};}
  return replaceRun(translatedContext(c,{revision:c.b.revision,node:resolved.content![0]}));
 };
 addReadback(replace,blockResult);
 installOtherContentOperations(handlers);
 installResourceTranslation(handlers);
 for(const operation of ['post_v1_documents','patch_v1_documents_id','post_v1_documents_documentId_blocks','patch_v1_documents_documentId_blocks_blockId','post_v1_documents_documentId_blocks_batch','post_v1_templates','patch_v1_templates_id','put_v1_daily_notes_date','patch_v1_daily_notes_date']){
  const d=handlers[operation],run=d.run;
  d.run=async c=>{
   try{return await run(c);}catch(error){
    if(!(isPublic(c.b)||c.b.changes)||!(error instanceof AccessError))throw error;
    const messages:Record<string,string>={invalid_editor_structure:'Check the arrangement of blocks and their children. Lists need items, tables need rows and cells, and organized components need the named parts shown in their examples.',invalid_editor_node:'Choose a supported Penned block type.',unknown_editor_attribute:'Use only the settings supported by this Penned block.',invalid_editor_mark:'Choose supported rich-text formatting.',daily_note_component_only:'Place rating, slider and selection components in an eligible template or daily-note document.',page_reference_parent_mismatch:'The referenced page must be a child of the document containing this page block.',invalid_attachment_reference:'Choose an existing, available attachment from the connected Space.'};
    if(messages[error.code])throw new PublicContentError('invalid_public_content',messages[error.code]);throw error;
   }
  };
 }
}

function installOtherContentOperations(handlers:Record<string,Definition>){
 for(const operation of ['get_v1_documents','get_v1_documents_id_tree','get_v1_templates_id_tree','get_v1_daily_notes']){
  addReadFormat(handlers[operation],async(c,rows)=>{
   const result=[];for(const row of rows){const document=await documentRow(c.db,c.s,row.id);result.push(await documentResult(c,document));}return result;
  });
 }
 addReadFormat(handlers.get_v1_documents_id_revisions_revisionId,async(c,row)=>{const format=requestedFormat(c)!;return {...Object.fromEntries(['id','documentID','createdAt','revision','reason','isAutomatic'].filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])),format,simplified:format!=='blocks',content:encodePublicContent(format==='blocks'?await publicReferenceView(c,row.tipTapJSON):row.tipTapJSON,format)};});
 for(const operation of ['post_v1_documents_id_duplicate','post_v1_documents_id_move','post_v1_documents_id_restore','post_v1_documents_id_revisions_revisionId_restore','post_v1_templates_id_instantiate','post_v1_styles_id_apply']){
  handlers[operation].queries=[...new Set([...(handlers[operation].queries??[]),'format'])];addReadback(handlers[operation],documentResult);
 }
 handlers.post_v1_documents_documentId_blocks_blockId_move.queries=['format'];addReadback(handlers.post_v1_documents_documentId_blocks_blockId_move,blockResult);
 const batch=handlers.post_v1_documents_documentId_blocks_batch,batchRun=batch.run;
 const position={parentID:nullableID,index:z.number().int().nonnegative()};
 const publicChange=z.discriminatedUnion('action',[
  z.object({action:z.literal('add'),...position,block:z.unknown()}).strict(),
  z.object({action:z.literal('update'),id:nullableID.unwrap(),block:z.unknown()}).strict(),
  z.object({action:z.literal('remove'),id:nullableID.unwrap()}).strict(),
  z.object({action:z.literal('move'),id:nullableID.unwrap(),...position}).strict()
 ]);
 batch.schema=z.union([z.object({revision:rev,mode:z.enum(['atomic','partial']).optional(),changes:z.array(publicChange).min(1).max(100)}).strict(),batch.schema]);
 batch.run=async c=>{
  if(!c.b.changes)return batchRun(c);await lockSpace(c.db,c.s);const doc=await documentRow(c.db,c.s,c.p.documentId,false,true);contentWriteAccess(c,doc);checkRevision(doc,c.b.revision);
  if(c.b.mode==='partial'){
   if(c.b.changes.some((change:any)=>change.action!=='add'||!change.parentID)||new Set(c.b.changes.map((change:any)=>change.parentID)).size!==c.b.changes.length)throw new AccessError(422,'interdependent_batch_requires_atomic');
   const edits:any[]=[],indexes:number[]=[],failures:any[]=[];
   for(const [index,change]of c.b.changes.entries()){
    try{const node=(await resolvePublicReferences(c,{type:'doc',content:[decodePublicBlock(change.block)]})).content![0];edits.push({kind:'insert',parentID:change.parentID,index:change.index,node});indexes.push(index);}
    catch(error){if(!(error instanceof AccessError))throw error;failures.push({index,status:'failed',code:error.code});}
   }
   const result=await batchRun({...c,b:{revision:c.b.revision,mode:'partial',edits}});
   return {...result,results:[...(result.results??[]).map((row:any)=>({...row,index:indexes[row.index]})),...failures].sort((a,b)=>a.index-b.index)};
  }
  let current=doc.tipTapJSON as NodeJSON;const edits:any[]=[];
  for(const change of c.b.changes){
   let edit:any;
   if(change.action==='add')edit={kind:'insert',parentID:change.parentID,index:change.index,node:decodePublicBlock(change.block)};
   else if(change.action==='update'){
    const target=indexBlocks(current).find(b=>b.id===change.id);if(!target)throw new AccessError(404,'block_not_found');
    const old=target.path.reduce((n,index)=>n.content![index],current);edit=replacementEdit(current,change.id,decodePublicBlock(change.block,old));
   }else edit={kind:change.action==='remove'?'remove':'move',id:change.id,...(change.action==='move'?{parentID:change.parentID,index:change.index}:{})};
   if(edit.node)edit.node=(await resolvePublicReferences(c,{type:'doc',content:[edit.node]},current)).content![0];
   current=editBlocks(current,[edit],await D.allowsComponents(c.db,c.s,doc));edits.push(edit);
  }
  return batchRun({...c,b:{revision:c.b.revision,mode:'atomic',edits}});
 };
 const dailyChange=handlers.patch_v1_daily_notes_date,dailyRun=dailyChange.run;
 dailyChange.schema=z.union([z.object({revision:rev,title:title.optional(),isFavorite:z.boolean().optional(),...contentFields}).strict(),dailyChange.schema]);
 dailyChange.run=async c=>{
  if(!isPublic(c.b))return dailyRun(c);await lockSpace(c.db,c.s);T.civilDate(c.p.date);
  const row=(await c.db.query('SELECT * FROM documents WHERE "spaceID"=$1 AND "dailyNoteDate"=$2 AND NOT "isTrashed" AND NOT "isArchived" FOR UPDATE',[c.s.spaceID,c.p.date])).rows[0];
  if(!row)throw new AccessError(404,'daily_note_not_found');checkRevision(row,c.b.revision);
  const content=await resolvePublicReferences(c,decodePublicContent(c.b.format,c.b.content,row.tipTapJSON),row.tipTapJSON);
  let revision=c.b.revision;
  if(c.b.title!==undefined||c.b.isFavorite!==undefined)revision=(await dailyRun({...c,b:{revision,...Object.fromEntries(['title','isFavorite'].filter(key=>Object.hasOwn(c.b,key)).map(key=>[key,c.b[key]]))}})).revision;
  return D.saveDocumentBody(c.db,c.s,row.id,String(revision),content);
 };
 addReadback(dailyChange,documentResult);
 const dailyCreate=handlers.put_v1_daily_notes_date,dailyCreateRun=dailyCreate.run;
 dailyCreate.schema=z.union([z.object({...contentFields}).strict(),dailyCreate.schema]);
 dailyCreate.run=async c=>{
  if(!isPublic(c.b))return dailyCreateRun(c);
  const result=await dailyCreateRun({...c,b:{}});
  if(!result.created)throw new PublicContentError('daily_note_already_exists','This day already has a note. Append content to it or explicitly update it with its revision; creating it again will not replace existing writing.');
  const row=await documentRow(c.db,c.s,result.id,false,true),content=await resolvePublicReferences(c,decodePublicContent(c.b.format,c.b.content));
  return {...result,...await D.saveDocumentBody(c.db,c.s,row.id,String(row.revision),content)};
 };
 addReadback(dailyCreate,documentResult);
 const templateResult=async(c:Context,row:any)=>{
  if(!requestedFormat(c))return row;
  requireGrant(c.s,'documents','read');requireGrant(c.s,'blocks','read');
  const result=Object.fromEntries(['id','title','templateDescription','category','rootDocumentID','isBuiltIn','revision','createdAt','updatedAt'].filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
  if(row.rootDocumentID&&permitted(c.s,'documents','read')&&permitted(c.s,'blocks','read')){
   const doc=await documentRow(c.db,c.s,row.rootDocumentID),format=requestedFormat(c)!;Object.assign(result,{contentRevision:String(doc.revision),format,simplified:format!=='blocks',content:encodePublicContent(format==='blocks'?await publicReferenceView(c,doc.tipTapJSON):doc.tipTapJSON,format)});
  }
  else if(!row.rootDocumentID){const template=await T.templateRow(c.db,c.s,row.id),format=requestedFormat(c)!;if(template.tipTapJSON)Object.assign(result,{format,simplified:format!=='blocks',content:encodePublicContent(format==='blocks'?await publicReferenceView(c,template.tipTapJSON):template.tipTapJSON,format)});}
  return result;
 };
 addReadFormat(handlers.get_v1_templates_id,templateResult);
 addReadFormat(handlers.get_v1_templates,(c,rows)=>Promise.all(rows.map((row:any)=>templateResult(c,row))));
 for(const operation of ['post_v1_templates','patch_v1_templates_id']){
  const d=handlers[operation],run=d.run,editing=operation.startsWith('patch');
  d.schema=z.union([z.object({title:editing?title.optional():title,description:title.optional(),category:title.optional(),...(editing?{revision:rev}:{}),...contentFields}).strict(),d.schema]);
  d.run=async c=>{
   if(!isPublic(c.b))return run(c);await lockSpace(c.db,c.s);
   const result=await run({...c,b:withoutContent(c.b)}),template=await T.templateRow(c.db,c.s,result.id);
   if(template.isBuiltIn)throw new AccessError(403,'immutable_template');
   if(!template.rootDocumentID)throw new AccessError(503,'template_materialization_required');
   const row=await documentRow(c.db,c.s,template.rootDocumentID,false,true);
   const content=await resolvePublicReferences(c,decodePublicContent(c.b.format,c.b.content,editing?row.tipTapJSON:undefined),editing?row.tipTapJSON:undefined);
   await D.saveDocumentBody(c.db,c.s,row.id,String(row.revision),content);
   return result;
  };
  addReadback(d,templateResult);
 }
}
