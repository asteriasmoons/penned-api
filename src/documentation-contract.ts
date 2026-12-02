import type {DocOperation,Schema,Requirement} from './documentation-policy.js';
const text={type:'string'}, bool={type:'boolean'}, number={type:'number'}, integer={type:'integer'}, date={type:'string',format:'date-time'}, json={};
const nullable=(s:Schema)=>({anyOf:[s,{type:'null'}]});
const array=(s:Schema)=>({type:'array',items:s});
const object=(properties:Record<string,Schema>,required:string[]=[])=>({type:'object',properties,...(required.length?{required}:{}),additionalProperties:false});
const fields=(names:string[])=>object(Object.fromEntries(names.map(k=>[k,text])));
const envelope=(data:Schema)=>object({data},['data']);
const revision={anyOf:[text,integer]};
const doc=object({id:text,title:text,subtitle:nullable(text),icon:nullable(text),cover:nullable(text),appearanceJSON:json,cardStyleJSON:json,folderID:nullable(text),parentDocumentID:nullable(text),createdAt:date,updatedAt:date,revision,isFavorite:bool,dailyNoteDate:nullable(text),sortOrder:number});
const docContent=object({...doc.properties,tipTapJSON:json,plainText:text,previewText:text,wordCount:integer,characterCount:integer});
const folder=object({id:text,spaceID:text,parentFolderID:nullable(text),title:text,icon:nullable(text),iconColorHex:nullable(text),createdAt:date,updatedAt:date,sortOrder:number,revision});
const template=object({id:text,title:text,templateDescription:nullable(text),icon:nullable(text),category:text,isBuiltIn:bool,rootDocumentID:nullable(text),createdAt:date,updatedAt:date,revision});
const style=object({id:text,title:text,isBuiltIn:bool});
const block=object({id:text,type:text,parentBlockId:nullable(text),index:integer,path:array(integer),documentID:text,node:json});
const snapshot=object({id:text,documentID:text,createdAt:date,revision,reason:text,isAutomatic:bool});
const repeatRule=object({frequency:{enum:['daily','weekdays','weekly','monthly','yearly']},interval:{type:'integer',minimum:1,maximum:365},weekdays:array({type:'integer',minimum:1,maximum:7}),hour:{type:'integer',minimum:0,maximum:23},minute:{type:'integer',minimum:0,maximum:59},timeZoneID:text,anchor:number,anchorDay:nullable({type:'integer',minimum:1,maximum:31}),anchorMonth:nullable({type:'integer',minimum:1,maximum:12})},['frequency','interval','weekdays','hour','minute','timeZoneID','anchor']);
const occurrence=object({id:text,scheduledAt:nullable(number),completedAt:number,outcome:text,taskText:text,timeZoneID:text},['id','completedAt']);
const taskMetadata=object({id:text,occurrenceID:text,scheduledAt:nullable(number),reminderEnabled:bool,recurrence:nullable(repeatRule),history:array(occurrence)},['id','occurrenceID','reminderEnabled','history']);
const task=object({id:text,documentID:text,blockID:text,metadataJSON:taskMetadata,checked:bool,scheduledAt:nullable(number),recurring:bool});
const collection=object({id:text,documentID:text,name:text,activeViewID:text,createdAt:date,revision});
const field=object({id:text,collectionID:text,name:text,kind:text,configurationJSON:json,position:revision,icon:text,revision});
const view=object({id:text,collectionID:text,name:text,kind:text,configurationJSON:json,position:revision,revision});
const value=object({documentID:text,fieldID:text,valueJSON:json});
const entry=object({documentID:text,collectionID:text,position:revision,title:text,revision,values:array(value)});
const attachmentFile=object({attachmentID:text,relativePath:text,name:text,mimeType:nullable(text),kind:text,size:integer,typeLabel:text,width:number,height:number,previewPath:text});
const attachment=object({id:text,documentID:text,originalFileName:text,mimeType:nullable(text),uti:nullable(text),fileSize:integer,createdAt:date,revision:text,previewStatus:text,deletedAt:date,file:attachmentFile});
const webhook=object({id:text,destination:text,categories:array(text),enabled:bool,revision:text,createdAt:date,updatedAt:date});
const delivery=object({id:text,subscriptionID:text,resource:text,category:text,event:text,status:text,attempts:integer,lastError:nullable(text),nextAttemptAt:nullable(date),deliveredAt:nullable(date),createdAt:date});
const search=object({type:text,id:text,documentID:text,blockID:text,title:text,snippet:text});
const change=object({id:text,resource:text,category:text,key:{type:'object',additionalProperties:text},revision,event:text,occurredAt:date});
const link=fields(['blockID','documentID','sourceDocumentID','title']);
const pagination=object({offset:integer,limit:integer,hasMore:bool,nextOffset:nullable(integer)},['offset','limit','hasMore','nextOffset']);
const minimal=object({status:text,id:text,documentID:text,blockID:text,blockIDs:array(text),collectionID:text,fieldID:text,viewID:text,rootDocumentID:text,revision,occurrenceID:text,created:bool,deleted:bool,trashed:bool,restored:bool,operationID:text,results:array(object({index:integer,status:text,code:text}))},['status']);
const signedUpload=object({uploadID:text,url:text,expiresAt:date,method:{const:'PUT'},headers:{type:'object',additionalProperties:text}});
const signedDownload=object({url:text,expiresIn:integer,filename:text});
const asyncAck=envelope(object({operationID:text,status:{const:'pending'}},['operationID','status']));
const receipt=object({id:text,status:{enum:['pending','processing','completed','failed']},createdAt:date,updatedAt:date,result:json,error:object({code:text})});
const maps:Record<string,Schema>={
 get_v1_space:object({id:text,title:text,spaceDescription:nullable(text),icon:nullable(text),createdAt:date,updatedAt:date}),
 get_v1_me:object({connectionID:text,keyID:text,spaceID:text,permissions:json}),get_v1_capabilities:object({spaceID:text,permissions:json}),
 get_v1_documents:doc,get_v1_documents_id:docContent,get_v1_documents_id_tree:doc,
 get_v1_documents_id_revisions:snapshot,get_v1_documents_id_revisions_revisionId:object({...snapshot.properties,tipTapJSON:json}),
 get_v1_folders:folder,get_v1_folders_id:folder,get_v1_folders_id_children:object({folders:array(folder),documents:array(object({id:text,title:text,subtitle:nullable(text),revision}))}),
 get_v1_daily_notes:object({id:text,title:text,dailyNoteDate:text,revision,createdAt:date,updatedAt:date}),get_v1_daily_notes_date:docContent,get_v1_daily_notes_settings:object({spaceID:text,templateID:nullable(text),revision}),
 get_v1_tasks:task,get_v1_tasks_id:object({...task.properties,spaceID:text,revision}),get_v1_tasks_id_source:object({taskID:text,documentID:text,blockID:text,parentDocumentID:nullable(text),rootDocumentID:text}),get_v1_tasks_id_occurrences:object({taskID:text,current:object({id:text,scheduledAt:nullable(number),checked:bool}),history:array(occurrence)}),
 get_v1_templates:template,get_v1_templates_id:template,get_v1_templates_categories:fields(['name']),get_v1_templates_id_tree:doc,get_v1_templates_id_blocks:block,
 get_v1_styles:style,get_v1_collections:collection,get_v1_collections_id:object({...collection.properties,fields:array(field),views:array(view),entries:array(entry),values:array(value)}),
 get_v1_attachments:attachment,get_v1_attachments_id:attachment,get_v1_documents_id_attachments:attachment,
 get_v1_webhooks:webhook,get_v1_webhooks_id:webhook,get_v1_webhooks_id_deliveries:delivery,
 get_v1_tags:fields(['id','name','normalizedName']),get_v1_tags_name_matches:object({...fields(['id','name','normalizedName','documentID','blockID','occurrenceID']).properties,runsJSON:array(object({text,tagName:text},['text']))}),
 get_v1_documents_id_links:link,get_v1_documents_id_backlinks:link,get_v1_operations_id:receipt
};
export function responseContract(d:DocOperation,definition:any){
 const id=d.operationId,mutation=!['GET','HEAD'].includes(d.method);
 let resource=maps[id];
 if(id.startsWith('get_v1_documents_documentId_blocks'))resource=block;
 if(id.startsWith('get_v1_collections_id_fields'))resource=field;
 if(id.startsWith('get_v1_collections_id_views'))resource=view;
 if(id.startsWith('get_v1_collections_id_entries'))resource=entry;
 if(id==='get_v1_search'||id==='get_v1_ids_resolve'||id==='get_v1_changes'){
  const result=object({data:array(id==='get_v1_changes'?change:search),nextCursor:nullable(text),hasMore:bool},['data','nextCursor','hasMore']);
  return {responseSchema:result,responseFields:Object.keys(result.properties),responseCoverage:'source_mapped'};
 }
 if(d.transport==='binary')return {responseSchema:envelope(signedDownload),responses:{'200':{description:'Stream by default; signed URL when requested',content:{'application/octet-stream':{schema:{type:'string',format:'binary'}},'application/json':{schema:envelope(signedDownload)}}}},responseCoverage:'source_mapped'};
 if(mutation){
  const readback=definition?.readback;
  if(readback){
   if(id.includes('_blocks'))resource=block;
   else if(id.includes('_attachments'))resource=attachment;
   else if(id.includes('_daily_notes_settings'))resource=maps.get_v1_daily_notes_settings;
   else if(id.includes('_daily_notes')||id.includes('_documents')||id.includes('_instantiate')||id.includes('_styles'))resource=docContent;
   else if(id.includes('_folders'))resource=folder;
   else if(id.includes('_templates'))resource=template;
   else if(id.includes('_tasks'))resource=maps.get_v1_tasks_id;
   else if(id.includes('_collections_id_fields'))resource=field;
   else if(id.includes('_collections_id_views'))resource=view;
   else if(id.includes('_collections_id_entries'))resource=entry;
   else if(id.includes('_collections'))resource=maps.get_v1_collections_id;
   else if(id.includes('_webhooks'))resource=webhook;
  }
  const variants=[minimal,...(resource?[resource]:[]),...(d.transport==='multipart'?[signedUpload]:[])];
  const result=object({data:variants.length===1?minimal:{anyOf:variants},operation:object({documentIDs:array(text)})},['data']);
  const safe=object({data:d.transport==='multipart'?{anyOf:[minimal,signedUpload]}:minimal},['data']);
  return {responseSchema:result,minimalResponseSchema:safe,responseFields:resource?Object.keys(resource.properties??{}):Object.keys(minimal.properties),responseCoverage:readback&&!resource?'partial':'source_mapped',responses:{'200':{description:'Mutation completed',content:{'application/json':{schema:result}}},'201':{description:'Resource created or signed upload issued when applicable',content:{'application/json':{schema:result}}},...(d.asyncEligible?{'202':{description:'Accepted; poll operation receipt',content:{'application/json':{schema:asyncAck}}}}:{})}};
 }
 if(!resource)return {responseSchema:null,responseCoverage:'unresolved'};
 const result=definition?.list?object({data:array(resource),pagination},['data','pagination']):envelope(resource);
 return {responseSchema:result,responseFields:Object.keys(resource.properties??{}),responseCoverage:'source_mapped'};
}
const req=(category:string,action='read'):Requirement=>({category,action});
const docRead=[req('blocks')];
export function enrichRules(d:DocOperation){
 const id=d.operationId,path=d.path,mutation=!['GET','HEAD'].includes(d.method);
 const rules:string[]=[],extraRequirements:Requirement[]=[],conditionalFields:Record<string,Requirement[]>={},conditionalQueries:Record<string,Requirement[]>={},conditionalBodyFields:Record<string,Requirement[]>={};
 let scopeRule:string|undefined;
 if(id==='get_v1_changes'||id.includes('_v1_webhooks')){scopeRule='readable_feed';rules.push('Restricted to current readable categories and originating key/Space.');}
 if(id==='get_v1_operations_id'){scopeRule='originating_receipt';rules.push('Only receipts created by the same key, connection and Space with unchanged grant fingerprint.');}
 if(id==='post_v1_documents_id_duplicate')extraRequirements.push(req('documents'),req('blocks'));
 if(id==='post_v1_templates_id_save_copy')extraRequirements.push(req('templates'));
 if(id==='get_v1_templates_id_blocks'||id.endsWith('_links')||id.endsWith('_backlinks'))extraRequirements.push(req('blocks'));
 if(id==='get_v1_documents'||id==='get_v1_documents_id'){conditionalQueries.tag=[req('tags'),req('blocks')];rules.push('type=dailyNote requires daily_notes read; type=template requires templates read.');}
 if(id==='get_v1_documents_id'||id==='get_v1_daily_notes_date'||mutation&&(/_documents|_daily_notes|_instantiate|_styles/.test(id)&&!/_blocks|_attachments/.test(id))){
  for(const name of ['tipTapJSON','plainText','previewText','wordCount','characterCount'])conditionalFields[name]=docRead;
 }
 if(id==='post_v1_documents'||id==='patch_v1_documents_id'){conditionalBodyFields.tipTapJSON=[req('blocks','write')];rules.push('Sending tipTapJSON requires blocks write.');}
 if(id==='delete_v1_documents_id')rules.push('Trash by default; permanent=true explicitly purges and requires an appropriate current revision.');
 if(id.endsWith('_duplicate'))rules.push('Copies the tree with fresh resource IDs; assets copied using independent logical paths; no inherited task/revision history.');
 if(path.includes('/blocks'))rules.push('Node payloads must match the registered editor schema. Preserve stable block IDs; block paths and indices are zero-based.');
 if(id==='post_v1_documents_documentId_blocks')rules.push('Only a top-level append with no parent or index may omit a revision; indexed or nested insertion requires it.');
 if(id.endsWith('_blocks_batch'))rules.push('Atomic by default. Partial mode is limited to independent insertions into distinct existing parents; max 100 edits.');
 if(id==='delete_v1_folders_id')rules.push('Children move to the parent folder. Documents write is additionally required if documents are affected.');
 if(path.includes('daily-notes'))rules.push('Dates are civil YYYY-MM-DD values; create-or-find is idempotent by date and uses the configured default template. A missing default template returns choose_daily_note_template. Setting a non-null template requires templates read.');
 if(path.includes('/tasks'))rules.push('Tracked tasks retain stable task and block IDs. Changes to the current occurrence require its actual occurrenceID; shared references are synchronized.');
 if(path.includes('/revisions'))rules.push('History belongs to the document, not an independent resource category. The snapshot ID is distinct from the document revision. Restoration creates a recovery snapshot and advances the document revision.');
 if(id.endsWith('_instantiate'))rules.push('Instantiate a new document or append to appendToID; supply appendRevision when appending. Daily-note-only interactive components cannot be inserted in ordinary documents.');
 if(path.includes('/styles'))rules.push('Only list and apply are external. Saved-style creation, modification and deletion are native-only.');
 if(path.includes('/collections'))rules.push('Field, view and entry IDs belong to the specified collection. Incompatible field changes require explicit allowClearing where supported. Entry values use field IDs.');
 if(path.includes('/attachments'))rules.push('File size/quota, SHA-256, upload mode, owner and reference rules apply. Multipart/signed/URL upload modes require idempotency; explicit cascade is needed when deleting references.');
 if(id==='get_v1_documents_id_publication')rules.push('Publication authority bridge is outstanding; no publishing or unpublishing operation is exposed.');
 if(d.asyncEligible)rules.push('Prefer: respond-async requires an idempotency key; 202 receipt is returned.');
 if(mutation)rules.push('Readback is authorized separately; write-only keys receive a minimal acknowledgment. Use Prefer: return=minimal to request it explicitly.');
 return {rules,extraRequirements,conditionalFields,conditionalQueries,conditionalBodyFields,scopeRule};
}
export function querySchema(name:string):Schema{
 switch(name){
 case 'limit':return {type:'integer',minimum:1,maximum:1000};
 case 'offset':return {type:'integer',minimum:0};
 case 'order':return {enum:['asc','desc']};
 case 'type':return {type:'string'};
 case 'includeDeleted':return {enum:['true','false']};
 case 'delivery':return {enum:['stream','signed'],default:'stream'};
 case 'start':case 'end':return {type:'string',format:'date'};
 case 'createdFrom':case 'createdTo':case 'modifiedFrom':case 'modifiedTo':return {type:'string',format:'date-time'};
 default:return {type:'string',maxLength:4096};
 }
}
