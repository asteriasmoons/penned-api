import {z} from 'zod';
import {Temporal} from '@js-temporal/polyfill';
import {AccessError} from '../auth/authorization.js';
import type {Context,Definition} from './handlers.js';
import {newResourceID} from '../sync-identities.js';
import {PublicContentError,contentFormats,decodePublicContent,encodePublicContent} from '../public-content.js';
import {propertyFields,decodeProperty,encodeProperty,publicColor} from '../public-content-custom.js';
import {taskRow} from '../resource-tasks.js';
import {getCollection} from '../resource-collections.js';
import {validateRule} from '../resource-recurrence.js';
import {lockSpace,requireGrant} from '../resource-scope.js';
import {documentRow} from '../resource-scope.js';
import {saveDocumentBody} from '../resource-documents.js';
import {resolvePublicReferences,publicReferenceView} from './content-references.js';
import {indexBlocks,type NodeJSON} from '../editor/blocks.js';
import {checkRevision,withRevision,id,rev,title} from './behavior.js';
import {isPublicContentOperation} from '../public-content-boundaries.js';

const fail=(message:string):never=>{throw new PublicContentError('invalid_public_value',message,'value');};
const timestamp=z.string().refine(v=>/^\d{4}-\d{2}-\d{2}T/.test(v)&&/(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v)));
const days=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'] as const;
const repeat=z.object({frequency:z.enum(['daily','weekdays','weekly','monthly','yearly']),every:z.number().int().min(1).max(365).optional(),weekdays:z.array(z.enum(days)).max(7).optional(),timeZone:z.string().min(1).max(160),startsAt:timestamp.optional(),time:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),dayOfMonth:z.number().int().min(1).max(31).optional(),monthOfYear:z.number().int().min(1).max(12).optional()}).strict();
export const publicSchedule=z.object({at:timestamp.nullable().optional(),remind:z.boolean().optional(),repeat:repeat.nullable().optional()}).strict();
function schedule(input:any,previous:any={}){
 const result:any={};
 if(Object.hasOwn(input,'at'))result.scheduledAt=input.at===null?null:Date.parse(input.at)/1000;
 if(Object.hasOwn(input,'remind'))result.reminderEnabled=input.remind;
 if(Object.hasOwn(input,'repeat')){
  if(input.repeat===null)result.recurrence=null;
  else{
   const seconds=result.scheduledAt??previous.scheduledAt;if(seconds==null)fail('Choose a scheduled date and time before adding a repeat schedule.');
   const old=previous.recurrence,keepStart=old&&old.frequency===input.repeat.frequency&&old.timeZoneID===input.repeat.timeZone&&(result.scheduledAt===undefined||result.scheduledAt===previous.scheduledAt);
   const startsAt=input.repeat.startsAt?Date.parse(input.repeat.startsAt)/1000:keepStart?old.anchor:seconds;
   let local;try{local=Temporal.Instant.fromEpochMilliseconds(Math.round(startsAt*1000)).toZonedDateTimeISO(input.repeat.timeZone);}catch{return fail('Choose a valid time zone, such as America/Chicago.');}
   const time=input.repeat.time?.split(':').map(Number);
   result.recurrence=validateRule({frequency:input.repeat.frequency,interval:input.repeat.every??1,weekdays:(input.repeat.weekdays??[]).map((v:string)=>days.indexOf(v as typeof days[number])+1),hour:time?.[0]??(keepStart?old.hour:local.hour),minute:time?.[1]??(keepStart?old.minute:local.minute),timeZoneID:input.repeat.timeZone,anchor:startsAt,anchorDay:input.repeat.dayOfMonth??(keepStart?old.anchorDay:undefined)??local.day,anchorMonth:input.repeat.monthOfYear??(keepStart?old.anchorMonth:undefined)??local.month});
  }
 }
 return result;
}
function scheduleResult(metadata:any){
 const r=metadata?.recurrence;
 return {at:metadata?.scheduledAt==null?null:new Date(metadata.scheduledAt*1000).toISOString(),remind:metadata?.reminderEnabled===true,repeat:r?{frequency:r.frequency,every:r.interval,weekdays:(r.weekdays??[]).map((day:number)=>days[day-1]),timeZone:r.timeZoneID,startsAt:new Date(r.anchor*1000).toISOString(),time:String(r.hour).padStart(2,'0')+':'+String(r.minute).padStart(2,'0'),...(r.anchorDay!=null?{dayOfMonth:r.anchorDay}:{}),...(r.anchorMonth!=null?{monthOfYear:r.anchorMonth}:{})}:null};
}
const pick=(value:any,keys:string[])=>Object.fromEntries(keys.filter(key=>value[key]!==undefined).map(key=>[key,value[key]]));
const publicQuery=(d:Definition)=>{d.queries=[...new Set([...(d.queries??[]),'representation'])];};
const wants=(c:Context)=>{if(c.q.representation!==undefined&&c.q.representation!=='public')fail('Use representation=public.');return c.q.representation==='public'||c.q.format!==undefined;};
function project(d:Definition,render:(c:Context,row:any)=>any,body?:(c:Context)=>boolean){
 publicQuery(d);const run=d.run;d.run=async c=>{const enabled=wants(c),r=await run(c);return enabled&&!c.mutation?render(c,r):r;};
 if(d.readback){const read=d.readback;d.readback=async c=>{const row=await read(c);if(!wants(c)&&!body?.(c))return row;try{return await render(c,row);}catch(error){if(!(error instanceof PublicContentError))throw error;return {...pick(row,['id','documentID','revision']),contentAvailable:false,contentError:{code:error.code,message:error.publicMessage}};}};}
}
const taskDocuments=new WeakMap<object,Map<string,Promise<any>>>();
async function taskResult(c:Context,row:any){
 let documents=taskDocuments.get(c);if(!documents){documents=new Map();taskDocuments.set(c,documents);}
 if(!documents.has(row.documentID))documents.set(row.documentID,documentRow(c.db,c.s,row.documentID));
 const document=await documents.get(row.documentID)!,block=indexBlocks(document.tipTapJSON).find(block=>block.id===row.blockID);
 const text=(node:NodeJSON):string=>node.type==='taskList'?'':node.type==='inlineTag'?'#'+String(node.attrs?.name??''):node.text??(node.content??[]).map(text).join(' ');
 const writing=block?text(block.path.reduce((node,index)=>node.content![index],document.tipTapJSON as NodeJSON)).trim():undefined;
 return {...pick(row,['id','documentID','blockID','checked','scheduledAt','recurring']),revision:String(row.revision??document.revision),...(writing!==undefined?{text:writing}:{}),occurrenceID:row.metadataJSON?.occurrenceID,schedule:scheduleResult(row.metadataJSON)};
}
export function installResourceTranslation(handlers:Record<string,Definition>){
 const create=handlers.post_v1_tasks,createRun=create.run;
 const taskDraft=z.object({documentID:id,revision:rev,text:title,schedule:publicSchedule.optional(),existingBlockID:id.optional()}).strict();
 create.schema=z.union([taskDraft,create.schema]);
 create.run=async c=>createRun(Object.hasOwn(c.b,'config')?c:{...c,b:{...pick(c.b,['documentID','revision','text','existingBlockID']),config:schedule(c.b.schedule??{})}});
 project(create,taskResult,c=>!Object.hasOwn(c.b,'config'));
 const change=handlers.patch_v1_tasks_id,changeRun=change.run;
 const taskChange=z.object({schedule:publicSchedule,occurrenceID:id.optional(),revision:rev.optional()}).strict();
 change.schema=z.union([taskChange,change.schema]);
 change.run=async c=>{
  if(!Object.hasOwn(c.b,'schedule'))return changeRun(c);
  await lockSpace(c.db,c.s);const row=await taskRow(c.db,c.s,c.p.id);
  if(c.b.revision!==undefined)checkRevision(row,c.b.revision);
  if(!c.b.occurrenceID&&c.b.revision===undefined)throw new AccessError(428,'task_version_required');
  return changeRun({...c,b:{occurrenceID:c.b.occurrenceID??row.metadataJSON.occurrenceID,config:schedule(c.b.schedule,row.metadataJSON)}});
 };
 project(change,taskResult,c=>Object.hasOwn(c.b,'schedule'));
 for(const operation of ['post_v1_tasks_id_complete','post_v1_tasks_id_skip','post_v1_tasks_id_reopen','delete_v1_tasks_id']){
  const d=handlers[operation],run=d.run;d.schema=z.union([z.object({current:z.literal(true),revision:rev}).strict(),d.schema]);
  d.run=async c=>{if(c.b.current!==true)return run(c);await lockSpace(c.db,c.s);const row=await taskRow(c.db,c.s,c.p.id);checkRevision(row,c.b.revision);return run({...c,b:{occurrenceID:row.metadataJSON.occurrenceID}});};
  if(d.readback)project(d,taskResult,c=>c.b.current===true||isPublicContentOperation()&&c.b.occurrenceID!==undefined);
 }
 project(handlers.get_v1_tasks_id,taskResult);
 project(handlers.get_v1_tasks,(c,rows)=>Promise.all(rows.map((r:any)=>taskResult(c,r))));
 project(handlers.get_v1_tasks_id_occurrences,(_c,row)=>({taskID:row.taskID,current:{...row.current,scheduledAt:row.current.scheduledAt==null?null:new Date(row.current.scheduledAt*1000).toISOString()},history:(row.history??[]).map((v:any)=>({id:v.id,scheduledAt:v.scheduledAt==null?null:new Date(v.scheduledAt*1000).toISOString(),completedAt:new Date(v.completedAt*1000).toISOString(),outcome:v.outcome,text:v.taskText}))}));
 installCollections(handlers);
 for(const operation of ['get_v1_tags','get_v1_tags_name_matches'])project(handlers[operation],(_c,rows)=>rows.map((row:any)=>({...pick(row,['id','name','documentID','blockID']),...(row.runsJSON?{text:(Array.isArray(row.runsJSON)?row.runsJSON:[]).map((run:any)=>run.text??'').join('')}:{})})));
 for(const operation of ['get_v1_attachments','get_v1_documents_id_attachments','get_v1_attachments_id','post_v1_attachments','post_v1_documents_id_attachments','patch_v1_attachments_id']){
  const d=handlers[operation];project(d,(_c,row)=>Array.isArray(row)?row.map(attachmentResult):attachmentResult(row));
 }
 for(const operation of ['get_v1_folders','get_v1_folders_id','get_v1_folders_id_children','post_v1_folders','patch_v1_folders_id','post_v1_folders_id_move']){
  project(handlers[operation],(_c,row)=>Array.isArray(row)?row.map(folderResult):row?.folders?{folders:row.folders.map(folderResult),documents:(row.documents??[]).map((d:any)=>pick(d,['id','title','folderID','parentDocumentID','revision','isFavorite']))}:folderResult(row));
 }
}
function attachmentResult(row:any){return {...pick(row,['id','documentID','revision','createdAt','deletedAt','previewStatus','originalFileName','fileSize']),name:row.originalFileName,mimeType:row.mimeType,size:row.fileSize,downloadPath:'/v1/attachments/'+encodeURIComponent(row.id)+'/content',thumbnailPath:'/v1/attachments/'+encodeURIComponent(row.id)+'/thumbnail'};}
function folderResult(row:any){return pick(row,['id','title','parentFolderID','icon','iconColorHex','sortOrder','revision','createdAt','updatedAt']);}
const scalar=z.union([z.string().max(1_000_000),z.number().finite(),z.boolean(),z.array(z.string().max(4096))]).nullable();
const values=z.array(z.object({field:id,value:scalar}).strict()).max(100);
async function collectionForWrite(c:Context){
 requireGrant(c.s,'collections','write');await lockSpace(c.db,c.s);
 const scope={...c.s,permissions:{...c.s.permissions,collections:'read_write'}};
 return getCollection(c.db,scope,c.p.id);
}
function findField(collection:any,key:string,allowTitle=false){const matches=collection.fields.filter((f:any)=>f.id===key||f.name===key);if(allowTitle&&matches.length===0&&(key==='Title'||key==='$title'))return {id:'$title',kind:'text',name:'Title',configurationJSON:{}};if(matches.length!==1)fail('Choose a field ID or an unambiguous field name from this collection.');return matches[0];}
function nativeValue(field:any,value:any){if(value===null)return {text:'',checked:field.kind==='checkbox'?null:undefined,optionIDs:[]};const p=decodeProperty({kind:field.kind,value},field.configurationJSON??{},fail);return {text:p.value??'',checked:field.kind==='checkbox'?p.checked:undefined,optionIDs:p.selectedOptionIDs??[]};}
function publicValue(field:any,value:any){return encodeProperty({...field.configurationJSON,kind:field.kind,value:value?.text??'',checked:value?.checked,selectedOptionIDs:value?.optionIDs??[]}).value;}
function fieldResult(row:any){return {...pick(row,['id','collectionID','position','icon','revision']),...encodeProperty({...row.configurationJSON,kind:row.kind,name:row.name}),type:row.kind,kind:row.kind,value:undefined};}
function viewResult(row:any,collection?:any){
 const v=row.configurationJSON??{};
 return {...pick(row,['id','collectionID','name','position','revision']),type:row.kind,kind:row.kind,fields:v.visibleFieldIDs??[],matchAll:v.matchAll??true,filters:(v.filters??[]).map((f:any)=>{const field=collection?.fields.find((field:any)=>field.id===f.fieldID);return {id:f.id,field:f.fieldID==='$title'?'Title':f.fieldID,comparison:f.operation,value:field?publicValue(field,f.value):f.value?.text??null};}),sorts:(v.sorts??[]).map((s:any)=>({id:s.id,field:s.fieldID==='$title'?'Title':s.fieldID,direction:s.ascending?'ascending':'descending'})),galleryColumns:v.galleryColumns??2,showCover:v.showsCover??true,compact:v.compactCards??false,columns:v.kanbanColumns??[],assignments:v.kanbanAssignments??{},columnOrder:v.kanbanEntryOrder??{}};
}
function entryResult(collection:any,row:any){return {...pick(row,['documentID','collectionID','title','position','revision']),values:(row.values??collection.values.filter((v:any)=>v.documentID===row.documentID)).flatMap((v:any)=>{const f=collection.fields.find((f:any)=>f.id===v.fieldID);return f?[{field:f.id,name:f.name,value:publicValue(f,v.valueJSON)}]:[];})};}
function collectionResult(collection:any){return {...pick(collection,['id','documentID','name','activeViewID','revision','createdAt']),fields:collection.fields.map((f:any)=>fieldResult(withRevision(f))),views:collection.views.map((v:any)=>viewResult(withRevision(v),collection)),entries:collection.entries.map((e:any)=>entryResult(collection,e))};}
function installCollections(handlers:Record<string,Definition>){
 const create=handlers.post_v1_collections,createRun=create.run;
 create.schema=z.union([z.object({documentID:id,revision:rev,name:title,type:z.enum(['table','gallery','kanban']).optional(),viewName:title.optional()}).strict(),create.schema]);
 create.run=async c=>createRun(c.b.kind?c:{...c,b:{documentID:c.b.documentID,revision:c.b.revision,name:c.b.name,kind:c.b.type??'table',viewName:c.b.viewName??'Main'}});
 project(create,(_c,row)=>collectionResult(row),c=>!c.b.kind);
 for(const operation of ['patch_v1_collections_id'])project(handlers[operation],(_c,row)=>collectionResult(row));
 const fields={...propertyFields,type:propertyFields.kind};delete (fields as any).kind;delete (fields as any).value;
 for(const operation of ['post_v1_collections_id_fields','patch_v1_collections_id_fields_itemId']){
  const d=handlers[operation],run=d.run,editing=operation.startsWith('patch');
  const schema=z.object({...fields,name:editing?title.optional():title,type:editing?propertyFields.kind.optional():propertyFields.kind,icon:title.optional(),...(editing?{revision:rev,allowClearing:z.boolean().optional()}:{})}).strict();
  d.schema=z.union([schema,d.schema]);
  d.run=async c=>{
   if(c.b.kind||c.b.configuration)return run(c);
   const collection=await collectionForWrite(c),old=editing?collection.fields.find((f:any)=>f.id===c.p.itemId):undefined;
   if(editing&&!old)fail('Choose an existing field from this collection.');
   const kind=c.b.type??old?.kind,name=c.b.name??old?.name;
   const configuration=decodeProperty({...c.b,name,kind},old?.configurationJSON,fail);
   return run({...c,b:{...pick(c.b,['icon','revision','allowClearing']),name,kind,configuration}});
  };
  project(d,(_c,row)=>fieldResult(row),c=>!c.b.kind&&!c.b.configuration);
 }
 const filter=z.object({id:id.optional(),field:id,comparison:z.enum(['equals','notEquals','contains','notContains','greater','less','greaterEqual','lessEqual','isEmpty','isNotEmpty']),value:scalar.optional()}).strict();
 const sort=z.object({id:id.optional(),field:id,direction:z.enum(['ascending','descending']).optional()}).strict();
 const column=z.object({id:id.optional(),name:title,color:publicColor.optional(),collapsed:z.boolean().optional()}).strict();
 const viewFields={name:title,type:z.enum(['table','gallery','kanban']),fields:z.array(id).max(100).optional(),filters:z.array(filter).max(100).optional(),matchAll:z.boolean().optional(),sorts:z.array(sort).max(100).optional(),galleryColumns:z.number().int().min(1).max(3).optional(),showCover:z.boolean().optional(),compact:z.boolean().optional(),columns:z.array(column).min(1).max(100).optional(),assignments:z.record(id,id).optional(),columnOrder:z.record(id,z.array(id)).optional()};
 for(const operation of ['post_v1_collections_id_views','patch_v1_collections_id_views_itemId']){
  const d=handlers[operation],run=d.run,editing=operation.startsWith('patch');
  d.schema=z.union([z.object({...viewFields,...(editing?{name:title.optional(),type:viewFields.type.optional(),revision:rev}:{})}).strict(),d.schema]);
  d.run=async c=>{
   if(c.b.kind||c.b.configuration)return run(c);
   const collection=await collectionForWrite(c),config:any={};
   const previous=collection.views.find((v:any)=>v.id===c.p.itemId);
   if(editing&&!previous)fail('Choose an existing view from this collection.');
   for(const [input,stored]of [['filters','filters'],['sorts','sorts'],['columns','kanbanColumns']])for(const item of c.b[input]??[]){
    if(item.id&&!(previous?.configurationJSON?.[stored]??[]).some((old:any)=>old.id===item.id))fail('Omit IDs for new view components; retain a returned ID only when editing an existing component.');
   }
   for(const [field,key]of Object.entries({fields:'visibleFieldIDs',matchAll:'matchAll',galleryColumns:'galleryColumns',showCover:'showsCover',compact:'compactCards',assignments:'kanbanAssignments',columnOrder:'kanbanEntryOrder'}))if(Object.hasOwn(c.b,field))config[key]=field==='fields'?c.b.fields.map((f:string)=>findField(collection,f).id):c.b[field];
   if(c.b.filters)config.filters=c.b.filters.map((f:any)=>{const field=findField(collection,f.field,true);return {id:f.id??newResourceID(),fieldID:field.id,operation:f.comparison,value:nativeValue(field,f.value??null)};});
   if(c.b.sorts)config.sorts=c.b.sorts.map((s:any)=>({id:s.id??newResourceID(),fieldID:findField(collection,s.field,true).id,ascending:s.direction!=='descending'}));
   if(c.b.columns)config.kanbanColumns=c.b.columns.map((v:any)=>({...v,id:v.id??newResourceID(),color:v.color??'#34363F',collapsed:v.collapsed??false}));
   for(const key of ['filters','sorts','kanbanColumns'])if(config[key]&&new Set(config[key].map((item:any)=>item.id)).size!==config[key].length)fail('Each view component must have a distinct Penned-assigned ID.');
   const columns=config.kanbanColumns??collection.views.find((v:any)=>v.id===c.p.itemId)?.configurationJSON?.kanbanColumns??[];
   const columnID=(key:string)=>{const matches=columns.filter((v:any)=>v.id===key||v.name===key);if(matches.length!==1)fail('Choose a column ID or an unambiguous column name.');return matches[0].id;};
   if(c.b.assignments)config.kanbanAssignments=Object.fromEntries(Object.entries(c.b.assignments).map(([entry,key])=>[entry,columnID(String(key))]));
   if(c.b.columnOrder)config.kanbanEntryOrder=Object.fromEntries(Object.entries(c.b.columnOrder).map(([key,entries])=>[columnID(key),entries]));
   return run({...c,b:{name:c.b.name??previous?.name,kind:c.b.type??previous?.kind,configuration:config,...(editing?{revision:c.b.revision}:{})}});
  };
  project(d,async(c,row)=>viewResult(row,await collectionForWrite(c)),c=>!c.b.kind&&!c.b.configuration);
 }
 for(const operation of ['post_v1_collections_id_entries','patch_v1_collections_id_entries_itemId']){
  const d=handlers[operation],run=d.run,editing=operation.startsWith('patch');
  const contentFields={format:z.enum(contentFormats).optional(),content:z.union([z.string().max(1_000_000),z.array(z.unknown()).max(10000)]).optional()};
  d.schema=z.union([z.object({...(!editing?{title}:{}),fields:values.optional(),...contentFields,...(editing?{revision:rev}:{})}).strict().refine(b=>(b.format===undefined)===(b.content===undefined)&&(!editing||b.fields!==undefined||b.format!==undefined)),d.schema]);
  d.queries=[...new Set([...(d.queries??[]),'format'])];
  d.run=async c=>{
   if(!Object.hasOwn(c.b,'fields')&&!c.b.format)return run(c);if(c.b.format){requireGrant(c.s,'documents','write');requireGrant(c.s,'blocks','write');}const collection=await collectionForWrite(c);
   const seen=new Set<string>();const converted=(c.b.fields??[]).map((v:any)=>{const field=findField(collection,v.field);if(seen.has(field.id))fail('Provide each collection field once.');seen.add(field.id);return {fieldID:field.id,value:nativeValue(field,v.value)};});
   const result=await run({...c,b:{...pick(c.b,['title','revision']),values:converted}});
   if(c.b.format){const row=await documentRow(c.db,c.s,editing?c.p.itemId:result.documentID,false,true),body=await resolvePublicReferences(c,decodePublicContent(c.b.format,c.b.content,editing?row.tipTapJSON:undefined),editing?row.tipTapJSON:undefined);const saved=await saveDocumentBody(c.db,c.s,row.id,String(row.revision),body);return {...result,revision:saved.revision};}
   return result;
  };
  project(d,async(c,row)=>{const scope={...c.s,permissions:{...c.s.permissions,collections:'read_write'}};return entryContent(c,entryResult(await getCollection(c.db,scope,c.p.id),row));},c=>Object.hasOwn(c.b,'fields')||!!c.b.format);
 }
 project(handlers.get_v1_collections_id,(_c,row)=>collectionResult(row));
 project(handlers.get_v1_collections,(_c,rows)=>rows.map((row:any)=>pick(withRevision(row),['id','documentID','name','activeViewID','revision','createdAt'])));
 for(const kind of ['fields','views','entries'])for(const suffix of ['', '_itemId']){
  const d=handlers['get_v1_collections_id_'+kind+suffix];
  if(kind==='entries')d.queries=[...new Set([...(d.queries??[]),'format'])];
  project(d,async(c,row)=>{const collection=kind==='entries'||kind==='views'?await getCollection(c.db,c.s,c.p.id):undefined;const render=kind==='fields'?fieldResult:kind==='views'?(view:any)=>viewResult(view,collection):(entry:any)=>entryContent(c,entryResult(collection,entry));return Array.isArray(row)?Promise.all(row.map(render)):render(row);});
 }
}
async function entryContent(c:Context,entry:any){
 const value=c.q.format??c.b.format;if(value===undefined)return entry;const parsed=z.enum(contentFormats).safeParse(value);if(!parsed.success)return fail('Choose text, markdown or blocks.');
 requireGrant(c.s,'blocks','read');requireGrant(c.s,'documents','read');const row=await documentRow(c.db,c.s,entry.documentID),format=parsed.data;
 return {...entry,format,simplified:format!=='blocks',content:encodePublicContent(format==='blocks'?await publicReferenceView(c,row.tipTapJSON):row.tipTapJSON,format)};
}
