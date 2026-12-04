import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';
import {AccessError} from './auth/authorization.js';
import type {NodeJSON} from './editor/blocks.js';

// Public HTTP execution only. Native synchronization calls the shared services
// directly and must retain the editor's full capabilities.
const publicExecution=new AsyncLocalStorage<boolean>();
export const runPublicContentOperation=<T>(work:()=>Promise<T>)=>publicExecution.run(true,work);
export const isPublicContentOperation=()=>publicExecution.getStore()===true;
const defaults=JSON.parse(readFileSync(new URL('./editor/registered-schema.json',import.meta.url),'utf8')).nodes;
export const inAppOnlyAttributes:Record<string,string[]>={
 iconCallout:['icon','iconColor','imagePath','imageTint'],
 gridCard:['icon','iconColor'],
 countdown:['icon','iconColor','imagePath','originalIconColors']
};
const visit=(root:NodeJSON,fn:(n:NodeJSON,parent:NodeJSON|null)=>void,parent:NodeJSON|null=null)=>{fn(root,parent);for(const n of root.content??[])visit(n,fn,root);};
const nodes=(root:NodeJSON)=>{const out=new Map<string,NodeJSON>();visit(root,n=>{if(typeof n.attrs?.id==='string')out.set(n.attrs.id,n);});return out;};
export function publicContentView(root:NodeJSON):NodeJSON{
 const copy=structuredClone(root);
 const clean=(n:NodeJSON)=>{if(n.content)n.content=n.content.filter(c=>c.type!=='linkedCalendarEvent');for(const c of n.content??[])clean(c);};
 clean(copy);return copy;
}
export function preserveInAppContent(root:NodeJSON,previous:NodeJSON):NodeJSON{
 const copy=structuredClone(root),byID=nodes(copy);
 visit(previous,parent=>{
  const protectedChildren=(parent.content??[]).map((n,index)=>({n,index})).filter(x=>x.n.type==='linkedCalendarEvent');
  if(!protectedChildren.length)return;
  const target=parent===previous?copy:byID.get(String(parent.attrs?.id));
  if(!target)throw new AccessError(422,'in_app_content_container_required');
  target.content??=[];
  for(const {n,index}of protectedChildren){
   const present=target.content.find(c=>c.attrs?.id===n.attrs?.id);
   if(!present)target.content.splice(Math.min(index,target.content.length),0,structuredClone(n));
  }
 });
 return copy;
}
export function assertPublicContentMutation(previous:NodeJSON|null,next:NodeJSON){
 if(!publicExecution.getStore())return;
 const old=previous?nodes(previous):new Map<string,NodeJSON>(),after=nodes(next),oldParents=new Map<string,string>();
 if(previous)visit(previous,(n,p)=>{if(n.type==='tabPanel')oldParents.set(String(n.attrs?.id),String(p?.attrs?.id));});
 visit(next,(n,parent)=>{
  const before=old.get(String(n.attrs?.id));
  if(n.type==='linkedCalendarEvent'&&JSON.stringify(n)!==JSON.stringify(before))throw new AccessError(403,'in_app_content_only');
  for(const key of inAppOnlyAttributes[n.type]??[]){
   if(n.attrs?.[key]===undefined){
    if(before?.attrs&&Object.hasOwn(before.attrs,key))n.attrs={...n.attrs,[key]:structuredClone(before.attrs[key])};
    continue;
   }
   const expected=before?.attrs&&Object.hasOwn(before.attrs,key)?before.attrs[key]:defaults[n.type]?.attrs[key]?.default;
   if(JSON.stringify(n.attrs[key])!==JSON.stringify(expected))throw new AccessError(403,'icon_settings_in_app_only');
  }
  if(n.type==='tabPanel'&&oldParents.has(String(n.attrs?.id))&&oldParents.get(String(n.attrs?.id))!==String(parent?.attrs?.id))throw new AccessError(422,'tab_reordering_in_app_only');
 });
 for(const [id,before]of old){
  if(before.type==='linkedCalendarEvent'&&JSON.stringify(after.get(id))!==JSON.stringify(before))throw new AccessError(403,'in_app_content_only');
  if(before.type!=='tabs')continue;
  const current=after.get(id);if(!current)continue;
  const ids=(before.content??[]).map(n=>n.attrs?.id),surviving=new Set((current.content??[]).map(n=>n.attrs?.id));
  const a=ids.filter(id=>surviving.has(id)),b=(current.content??[]).map(n=>n.attrs?.id).filter(id=>ids.includes(id));
  if(JSON.stringify(a)!==JSON.stringify(b))throw new AccessError(422,'tab_reordering_in_app_only');
 }
}
export function normalizePublicContainers(root:NodeJSON){
 if(!publicExecution.getStore())return root;
 const clean=(n:NodeJSON):NodeJSON|null=>{
  if(n.content)n.content=n.content.map(clean).filter((v):v is NodeJSON=>v!==null);
  if(['tabs','listGrid','minimalFields'].includes(n.type)&&!n.content?.length)return null;
  if(n.type==='weekStrip'&&!n.content?.length)n.content=[{type:'weekDayPanel',attrs:{date:n.attrs?.selectedDate??new Date().toISOString().slice(0,10)},content:[{type:'paragraph'}]}];
  if(['doc','tabPanel','weekDayPanel','minimalFieldValue','informationCardBody','gridCard','iconCallout','plainCallout'].includes(n.type)&&!n.content?.length)n.content=[{type:'paragraph'}];
  return n;
 };
 return clean(root)??{type:'doc',content:[{type:'paragraph'}]};
}
// Also sanitize legacy read representations and block-tree responses. Private
// event IDs and attributes must not leak through a different public format.
export function publicResponseView(value:any):any{
 if(Array.isArray(value))return value.filter(v=>v?.type!=='linkedCalendarEvent'&&v?.node?.type!=='linkedCalendarEvent').map(publicResponseView);
 if(!value||typeof value!=='object')return value;
 if(value instanceof Date)return value;
 if(value.type==='linkedCalendarEvent'||value.node?.type==='linkedCalendarEvent')throw new AccessError(404,'block_not_found');
 return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,key==='attrs'&&inAppOnlyAttributes[value.type]&&v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([field])=>!inAppOnlyAttributes[value.type].includes(field))):publicResponseView(v)]));
}
