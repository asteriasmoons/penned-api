import {newResourceID} from './sync-identities.js';
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {documentRow,lockSpace,requireGrant,cleanTitle,assertRevision,type ResourceScope} from './resource-scope.js';
import {createDocument,persistContent,trashDocument} from './resource-documents.js';
import {emptyContent,walk} from './resource-content.js';
import type {NodeJSON} from './editor/blocks.js';
const fields=['text','number','select','multiSelect','date','checkbox','url','email'] as const;
const views=['table','gallery','kanban'] as const;
export type FieldKind=typeof fields[number];
export type ViewKind=typeof views[number];
export type Value={text:string;checked?:boolean|null;optionIDs:string[]};
export async function collectionRow(db:PoolClient,s:ResourceScope,id:string){
 const r=await db.query('SELECT c.* FROM collections c JOIN documents d ON d.id=c."documentID" WHERE c.id=$1 AND d."spaceID"=$2 AND NOT d."isTrashed" AND NOT d."isArchived"',[id,s.spaceID]);
 if(!r.rowCount)throw new AccessError(404,'collection_not_found');return r.rows[0];
}
export async function listCollections(db:PoolClient,s:ResourceScope){
 requireGrant(s,'collections','read');return (await db.query('SELECT c.* FROM collections c JOIN documents d ON d.id=c."documentID" WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" ORDER BY c.id',[s.spaceID])).rows;
}
export async function getCollection(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'collections','read');const c=await collectionRow(db,s,id);
 const fields=(await db.query('SELECT * FROM "collectionFields" WHERE "collectionID"=$1 ORDER BY position,id',[id])).rows;
 const views=(await db.query('SELECT * FROM "collectionViews" WHERE "collectionID"=$1 ORDER BY position,id',[id])).rows;
 const entries=(await db.query('SELECT e.*,d.title,d.revision FROM "collectionEntries" e JOIN documents d ON d.id=e."documentID" WHERE e."collectionID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" ORDER BY e.position,d.id',[id])).rows;
 const values=(await db.query('SELECT v.* FROM "collectionValues" v JOIN "collectionEntries" e ON e."documentID"=v."documentID" JOIN documents d ON d.id=e."documentID" WHERE e."collectionID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" ORDER BY v."documentID",v."fieldID"',[id])).rows;
 return {...c,fields,views,entries,values};
}
export async function createCollection(db:PoolClient,s:ResourceScope,ownerID:string,name:string,viewName:string,kind:ViewKind,revision:string){
 requireGrant(s,'collections','write');requireGrant(s,'blocks','write');requireGrant(s,'documents','write');await lockSpace(db,s);const owner=await documentRow(db,s,ownerID,false,true);assertRevision(owner,revision);
 if(owner.isArchived||!views.includes(kind)||!name.trim())throw new AccessError(422,'invalid_collection');
 if((await db.query('SELECT 1 FROM collections WHERE "documentID"=$1',[ownerID])).rowCount)throw new AccessError(409,'document_already_has_collection');
 const id=newResourceID(),viewID=newResourceID(),config=defaultView(kind);
 await db.query('INSERT INTO collections(id,"documentID",name,"activeViewID","createdAt") VALUES($1,$2,$3,$4,now())',[id,ownerID,name.trim(),viewID]);
 await db.query('INSERT INTO "collectionViews"(id,"collectionID",name,kind,"configurationJSON",position) VALUES($1,$2,$3,$4,$5::jsonb,0)',[viewID,id,cleanTitle(viewName,'Main'),kind,JSON.stringify(config)]);
 const body:NodeJSON=structuredClone(owner.tipTapJSON);body.content??=[];body.content.push({type:'collection',attrs:{id:newResourceID(),collectionID:id,documentID:ownerID}});
 await persistContent(db,s,owner,body);return {id,documentID:ownerID,viewID};
}
export async function renameCollection(db:PoolClient,s:ResourceScope,id:string,name:string){
 requireGrant(s,'collections','write');await lockSpace(db,s);await collectionRow(db,s,id);if(!name.trim())throw new AccessError(422,'invalid_collection_name');
 await db.query('UPDATE collections SET name=$2 WHERE id=$1',[id,name.trim()]);return {id};
}
function normalizeConfig(kind:FieldKind,name:string,config:Record<string,unknown>){
 if(!fields.includes(kind)||!name.trim())throw new AccessError(422,'invalid_field');
 const out:any={...config,kind,name:name.trim(),value:'',checked:false,selectedOptionIDs:[]};
 const options=out.options??[];if(!Array.isArray(options)||options.some((o:any)=>typeof o.id!=='string'||!o.id||typeof o.name!=='string'||!o.name.trim())||new Set(options.map((o:any)=>o.id)).size!==options.length)throw new AccessError(422,'invalid_field_options');
 out.options=options;
 if(kind==='number'){for(const k of ['minimum','maximum','step'])if(out[k]!==undefined&&out[k]!==''&&!Number.isFinite(Number(out[k])))throw new AccessError(422,'invalid_number_config');
 if(out.minimum!==undefined&&out.minimum!==''&&out.maximum!==undefined&&out.maximum!==''&&Number(out.minimum)>Number(out.maximum))throw new AccessError(422,'invalid_number_range');
 if(out.step!==undefined&&out.step!==''&&Number(out.step)<=0)throw new AccessError(422,'invalid_number_step');}
 return out;
}
export function normalizeValue(kind:FieldKind,config:any,input:Value):Value {
 if(typeof input.text!=='string'||!Array.isArray(input.optionIDs)||input.optionIDs.some(id=>typeof id!=='string')||(input.checked!=null&&typeof input.checked!=='boolean'))throw new AccessError(422,'invalid_collection_value');
 const allowed=new Set<string>((config.options??[]).map((o:any)=>o.id)),selected=Array.from(new Set(input.optionIDs)).sort();
 if(selected.some(id=>!allowed.has(id)))throw new AccessError(422,'unknown_collection_option');
 const value:Value={text:input.text,optionIDs:[]};
 if(kind==='select'||kind==='multiSelect'){value.text='';value.optionIDs=kind==='select'?selected.slice(0,1):selected;}
 if(kind==='checkbox'){value.text='';if(input.checked!=null)value.checked=input.checked;}
 if(kind==='email'&&value.text&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.text))throw new AccessError(422,'invalid_email_value');
 if(kind==='url'&&value.text){try{const url=new URL(/^[a-z][a-z0-9+.-]*:/i.test(value.text)?value.text:'https://'+value.text);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||/\s/.test(value.text))throw Error();}catch{throw new AccessError(422,'invalid_url_value');}}
 if(kind==='number'&&value.text){const n=Number(value.text),min=config.minimum===''||config.minimum==null?null:Number(config.minimum),max=config.maximum===''||config.maximum==null?null:Number(config.maximum),step=config.step===''||config.step==null?null:Number(config.step);
 if(!value.text.trim()||!Number.isFinite(n)||(min!==null&&n<min)||(max!==null&&n>max)||(step!==null&&Math.abs((n-(min??0))/step-Math.round((n-(min??0))/step))>1e-8))throw new AccessError(422,'invalid_numeric_value');}
 if(kind==='date'&&value.text){if(!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(value.text))throw new AccessError(422,'invalid_date_value');const date=new Date(value.text.length===10?value.text+'T12:00:00Z':value.text+':00Z');if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,value.text.length)!==value.text)throw new AccessError(422,'invalid_date_value');}
 return value;
}
function defaultView(kind:ViewKind){return {filters:[],matchAll:true,sorts:[],visibleFieldIDs:[],galleryColumns:2,showsCover:true,compactCards:false,kanbanColumns:kind==='kanban'?[{id:newResourceID(),name:'To Do',color:'#B59AD9'}]:[],kanbanAssignments:{},kanbanEntryOrder:{}};}
async function captureField(db:PoolClient,c:any,f:any){
 const values=(await db.query('SELECT * FROM "collectionValues" WHERE "fieldID"=$1',[f.id])).rows;
 const views=(await db.query('SELECT * FROM "collectionViews" WHERE "collectionID"=$1',[c.id])).rows;
 const id=newResourceID();await db.query('INSERT INTO collection_field_history(id,collection_id,field_id,field_json,values_json,views_json) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb)',[id,c.id,f.id,JSON.stringify(f),JSON.stringify(values),JSON.stringify(views)]);return {id,values,views};
}
async function fieldRow(db:PoolClient,collectionID:string,id:string){
 const r=await db.query('SELECT * FROM "collectionFields" WHERE id=$1 AND "collectionID"=$2',[id,collectionID]);if(!r.rowCount)throw new AccessError(404,'field_not_found');return r.rows[0];
}
export async function saveField(db:PoolClient,s:ResourceScope,collectionID:string,id:string|null,input:{name:string;kind:FieldKind;configuration:Record<string,unknown>;icon?:string},allowClearing=false){
 requireGrant(s,'collections','write');await lockSpace(db,s);const c=await collectionRow(db,s,collectionID),config=normalizeConfig(input.kind,input.name,input.configuration);
 const old=id?await fieldRow(db,collectionID,id):null;const fieldID=id??newResourceID();
 if(old){
  const rows=(await db.query('SELECT * FROM "collectionValues" WHERE "fieldID"=$1',[fieldID])).rows;
  const invalid=rows.filter(r=>{try{if(old.kind!==input.kind)return true;normalizeValue(input.kind,config,r.valueJSON);return false;}catch{return true;}});
  const viewRows=(await db.query('SELECT * FROM "collectionViews" WHERE "collectionID"=$1',[collectionID])).rows;
  const validOptions=new Set(config.options.map((o:any)=>o.id));
  const invalidFilter=(filter:any)=>filter.fieldID===fieldID&&(old.kind!==input.kind||(filter.value?.optionIDs??[]).some((x:string)=>!validOptions.has(x)));
  if(invalid.length||viewRows.some(v=>(v.configurationJSON.filters??[]).some(invalidFilter))){
   if(!allowClearing)throw new AccessError(409,'collection_value_confirmation_required');await captureField(db,c,old);
   for(const r of invalid)await db.query('DELETE FROM "collectionValues" WHERE "documentID"=$1 AND "fieldID"=$2',[r.documentID,fieldID]);
   for(const v of viewRows){const data=v.configurationJSON;data.filters=(data.filters??[]).filter((f:any)=>!invalidFilter(f));await db.query('UPDATE "collectionViews" SET "configurationJSON"=$2::jsonb WHERE id=$1',[v.id,JSON.stringify(data)]);}
  }
  await db.query('UPDATE "collectionFields" SET name=$2,kind=$3,"configurationJSON"=$4::jsonb,icon=$5 WHERE id=$1',[fieldID,input.name.trim(),input.kind,JSON.stringify(config),input.icon??old.icon]);
 }else{
  await db.query('INSERT INTO "collectionFields"(id,"collectionID",name,kind,"configurationJSON",position,icon) SELECT $1,$2,$3,$4,$5::jsonb,coalesce(max(position),-1)+1,$6 FROM "collectionFields" WHERE "collectionID"=$2',[fieldID,collectionID,input.name.trim(),input.kind,JSON.stringify(config),input.icon??'']);
  for(const v of (await db.query('SELECT * FROM "collectionViews" WHERE "collectionID"=$1',[collectionID])).rows){const data=v.configurationJSON;data.visibleFieldIDs=[...(data.visibleFieldIDs??[]),fieldID];await db.query('UPDATE "collectionViews" SET "configurationJSON"=$2::jsonb WHERE id=$1',[v.id,JSON.stringify(data)]);}
 }
 return {id:fieldID,collectionID};
}
export async function deleteField(db:PoolClient,s:ResourceScope,collectionID:string,id:string){
 requireGrant(s,'collections','write');await lockSpace(db,s);const c=await collectionRow(db,s,collectionID),field=await fieldRow(db,collectionID,id);
 const archived=await captureField(db,c,field);
 for(const v of archived.views){const data=v.configurationJSON;data.visibleFieldIDs=(data.visibleFieldIDs??[]).filter((x:string)=>x!==id);data.filters=(data.filters??[]).filter((x:any)=>x.fieldID!==id);data.sorts=(data.sorts??[]).filter((x:any)=>x.fieldID!==id);await db.query('UPDATE "collectionViews" SET "configurationJSON"=$2::jsonb WHERE id=$1',[v.id,JSON.stringify(data)]);}
 await db.query('DELETE FROM "collectionValues" WHERE "fieldID"=$1',[id]);await db.query('DELETE FROM "collectionFields" WHERE id=$1',[id]);return {id,recoveryID:archived.id};
}
export async function restoreDeletedField(db:PoolClient,s:ResourceScope,collectionID:string,recoveryID:string){
 requireGrant(s,'collections','write');await lockSpace(db,s);await collectionRow(db,s,collectionID);
 const r=await db.query('SELECT * FROM collection_field_history WHERE id=$1 AND collection_id=$2 AND restored_at IS NULL FOR UPDATE',[recoveryID,collectionID]);if(!r.rowCount)throw new AccessError(404,'field_history_not_found');
 const saved=r.rows[0],f=saved.field_json;
 if((await db.query('SELECT 1 FROM "collectionFields" WHERE id=$1',[f.id])).rowCount)throw new AccessError(409,'field_already_exists');
 await db.query('INSERT INTO "collectionFields"(id,"collectionID",name,kind,"configurationJSON",position,icon) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)',[f.id,collectionID,f.name,f.kind,JSON.stringify(f.configurationJSON),f.position,f.icon]);
 for(const v of saved.values_json){const valid=await db.query('SELECT 1 FROM "collectionEntries" WHERE "documentID"=$1 AND "collectionID"=$2',[v.documentID,collectionID]);if(!valid.rowCount)throw new AccessError(409,'field_recovery_entry_missing');await db.query('INSERT INTO "collectionValues"("documentID","fieldID","valueJSON") VALUES($1,$2,$3::jsonb)',[v.documentID,f.id,JSON.stringify(v.valueJSON)]);}
 for(const old of saved.views_json){const row=(await db.query('SELECT * FROM "collectionViews" WHERE id=$1 AND "collectionID"=$2',[old.id,collectionID])).rows[0];if(!row)continue;const data=row.configurationJSON,prior=old.configurationJSON;
 if((prior.visibleFieldIDs??[]).includes(f.id))data.visibleFieldIDs=Array.from(new Set([...(data.visibleFieldIDs??[]),f.id]));
 for(const key of ['filters','sorts'])data[key]=[...(data[key]??[]),...(prior[key]??[]).filter((x:any)=>x.fieldID===f.id)];
 await db.query('UPDATE "collectionViews" SET "configurationJSON"=$2::jsonb WHERE id=$1',[row.id,JSON.stringify(data)]);}
 await db.query('UPDATE collection_field_history SET restored_at=now() WHERE id=$1',[recoveryID]);return {id:f.id};
}
export async function saveValue(db:PoolClient,s:ResourceScope,collectionID:string,documentID:string,fieldID:string,input:Value){
 requireGrant(s,'collections','write');await lockSpace(db,s);await collectionRow(db,s,collectionID);await documentRow(db,s,documentID);
 const member=await db.query('SELECT 1 FROM "collectionEntries" WHERE "documentID"=$1 AND "collectionID"=$2',[documentID,collectionID]);if(!member.rowCount)throw new AccessError(404,'entry_not_found');
 const field=await fieldRow(db,collectionID,fieldID),value=normalizeValue(field.kind,field.configurationJSON,input);
 if(!value.text&&value.checked==null&&!value.optionIDs.length)await db.query('DELETE FROM "collectionValues" WHERE "documentID"=$1 AND "fieldID"=$2',[documentID,fieldID]);
 else await db.query('INSERT INTO "collectionValues"("documentID","fieldID","valueJSON") VALUES($1,$2,$3::jsonb) ON CONFLICT("documentID","fieldID") DO UPDATE SET "valueJSON"=EXCLUDED."valueJSON"',[documentID,fieldID,JSON.stringify(value)]);
 return {documentID,fieldID};
}
export async function saveView(db:PoolClient,s:ResourceScope,collectionID:string,id:string|null,input:{name:string;kind:ViewKind;configuration?:Record<string,unknown>}){
 requireGrant(s,'collections','write');await lockSpace(db,s);await collectionRow(db,s,collectionID);
 if(!views.includes(input.kind)||!input.name.trim())throw new AccessError(422,'invalid_view');
 const old=id?(await db.query('SELECT * FROM "collectionViews" WHERE id=$1 AND "collectionID"=$2',[id,collectionID])).rows[0]:null;
 if(id&&!old)throw new AccessError(404,'view_not_found');
 const viewID=id??newResourceID(),config:any={...defaultView(input.kind),...(old?.configurationJSON??{}),...(input.configuration??{})};
 const valid=new Set<string>((await db.query('SELECT id FROM "collectionFields" WHERE "collectionID"=$1',[collectionID])).rows.map(r=>r.id));
 valid.add('$title');
 if(!Array.isArray(config.visibleFieldIDs)||!Array.isArray(config.filters)||!Array.isArray(config.sorts)||[...config.visibleFieldIDs,...config.filters.map((f:any)=>f.fieldID),...config.sorts.map((f:any)=>f.fieldID)].some(x=>!valid.has(x)))throw new AccessError(422,'view_field_mismatch');
 if(input.kind==='kanban'){
  const columns=config.kanbanColumns;if(!Array.isArray(columns)||!columns.length||new Set(columns.map((x:any)=>x.id)).size!==columns.length||columns.some((x:any)=>typeof x.id!=='string'||typeof x.name!=='string'||!x.name.trim()))throw new AccessError(422,'invalid_kanban_columns');
  const ids=new Set(columns.map((x:any)=>x.id)),entries=new Set((await db.query('SELECT "documentID" FROM "collectionEntries" WHERE "collectionID"=$1',[collectionID])).rows.map(r=>r.documentID));
  if(Object.entries(config.kanbanAssignments??{}).some(([k,v])=>!entries.has(k)||!ids.has(v))||Object.entries(config.kanbanEntryOrder??{}).some(([k,v])=>!ids.has(k)||!Array.isArray(v)||v.some(x=>!entries.has(x))))throw new AccessError(422,'invalid_kanban_membership');
 }
 if(old)await db.query('UPDATE "collectionViews" SET name=$2,kind=$3,"configurationJSON"=$4::jsonb WHERE id=$1',[viewID,input.name.trim(),input.kind,JSON.stringify(config)]);
 else await db.query('INSERT INTO "collectionViews"(id,"collectionID",name,kind,"configurationJSON",position) SELECT $1,$2,$3,$4,$5::jsonb,coalesce(max(position),-1)+1 FROM "collectionViews" WHERE "collectionID"=$2',[viewID,collectionID,input.name.trim(),input.kind,JSON.stringify(config)]);
 return {id:viewID};
}
export async function selectView(db:PoolClient,s:ResourceScope,cid:string,id:string){
 requireGrant(s,'collections','write');await lockSpace(db,s);await collectionRow(db,s,cid);
 if(!(await db.query('SELECT 1 FROM "collectionViews" WHERE id=$1 AND "collectionID"=$2',[id,cid])).rowCount)throw new AccessError(404,'view_not_found');
 await db.query('UPDATE collections SET "activeViewID"=$2 WHERE id=$1',[cid,id]);return {id};
}
export async function deleteView(db:PoolClient,s:ResourceScope,cid:string,id:string){
 requireGrant(s,'collections','write');await lockSpace(db,s);await collectionRow(db,s,cid);
 const rows=(await db.query('SELECT id FROM "collectionViews" WHERE "collectionID"=$1 ORDER BY position,id',[cid])).rows;
 if(!rows.some(v=>v.id===id))throw new AccessError(404,'view_not_found');
 if(rows.length<=1)throw new AccessError(409,'last_collection_view');
 await db.query('UPDATE collections SET "activeViewID"=$3 WHERE id=$1 AND "activeViewID"=$2',[cid,id,rows.find(v=>v.id!==id).id]);await db.query('DELETE FROM "collectionViews" WHERE id=$1',[id]);return {id,deleted:true};
}
export async function addEntry(db:PoolClient,s:ResourceScope,cid:string,title:string){
 requireGrant(s,'collections','write');await lockSpace(db,s);const c=await collectionRow(db,s,cid);
 const d=await createDocument(db,s,{title:cleanTitle(title),parentDocumentID:c.documentID});
 await db.query('INSERT INTO "collectionEntries"("documentID","collectionID",position) SELECT $1,$2,coalesce(max(position),-1)+1 FROM "collectionEntries" WHERE "collectionID"=$2',[d.id,cid]);return {documentID:d.id,collectionID:cid};
}
export async function removeEntry(db:PoolClient,s:ResourceScope,cid:string,id:string,revision:string){
 requireGrant(s,'collections','write');await lockSpace(db,s);await collectionRow(db,s,cid);
 if(!(await db.query('SELECT 1 FROM "collectionEntries" WHERE "documentID"=$1 AND "collectionID"=$2',[id,cid])).rowCount)throw new AccessError(404,'entry_not_found');
 return trashDocument(db,s,id,revision);
}
export async function deleteCollection(db:PoolClient,s:ResourceScope,id:string){
 requireGrant(s,'collections','write');requireGrant(s,'blocks','write');requireGrant(s,'documents','write');await lockSpace(db,s);await collectionRow(db,s,id);
 const rows=(await db.query('SELECT * FROM documents WHERE "spaceID"=$1 AND "tipTapJSON"::text LIKE $2',[s.spaceID,'%'+id+'%'])).rows;
 function remove(n:NodeJSON):NodeJSON|null{
  if(n.type==='collection'&&n.attrs?.collectionID===id)return null;
  if(n.content)n.content=n.content.map(remove).filter((x):x is NodeJSON=>x!==null);return n;
 }
 for(const row of rows){let found=false;walk(row.tipTapJSON,n=>{if(n.type==='collection'&&n.attrs?.collectionID===id)found=true;});if(!found)continue;const body=remove(structuredClone(row.tipTapJSON))!;if(!body.content?.length)body.content=emptyContent().content;await persistContent(db,s,row,body);}
 await db.query('DELETE FROM "collectionValues" WHERE "fieldID" IN(SELECT id FROM "collectionFields" WHERE "collectionID"=$1)',[id]);
 await db.query('DELETE FROM collection_field_history WHERE collection_id=$1',[id]);
 for(const table of ['collectionFields','collectionViews','collectionEntries'])await db.query('DELETE FROM "'+table+'" WHERE "collectionID"=$1',[id]);
 await db.query('DELETE FROM collections WHERE id=$1',[id]);return {id,deleted:true};
}
