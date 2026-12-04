import {newResourceID} from './sync-identities.js';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Schema, type NodeSpec, type MarkSpec } from 'prosemirror-model';
import { indexBlocks,type NodeJSON } from './editor/blocks.js';
import { AccessError } from './auth/authorization.js';
import {normalizePublicContainers,isPublicContentOperation} from './public-content-boundaries.js';
type Attributes=Record<string,{default?:unknown;required?:boolean}>;
type Registered={nodes:Record<string,{content:string;group:string;inline:boolean;atom:boolean;marks:string|null;attrs:Attributes}>;marks:Record<string,{group:string;excludes:string|null;attrs:Attributes}>;topNode:string};
const catalog=JSON.parse(readFileSync(new URL('./editor/registered-schema.json',import.meta.url),'utf8')) as Registered;
const attrs=(a:Attributes)=>Object.fromEntries(Object.entries(a).map(([k,v])=>[k,Object.hasOwn(v,'default')?{default:v.default}:{}]));
const schema=new Schema({topNode:catalog.topNode,nodes:Object.fromEntries(Object.entries(catalog.nodes).map(([name,v])=>[name,{content:v.content,group:v.group,inline:v.inline,atom:v.atom,marks:v.marks??undefined,attrs:attrs(v.attrs)} as NodeSpec])),marks:Object.fromEntries(Object.entries(catalog.marks).map(([name,v])=>[name,{group:v.group,excludes:v.excludes??undefined,attrs:attrs(v.attrs)} as MarkSpec]))});
export function walk(root:NodeJSON,fn:(node:NodeJSON)=>void){fn(root);for(const child of root.content??[])walk(child,fn);}
export const hasComponents=(root:NodeJSON)=>{let found=false;walk(root,n=>{if(n.type==='templateComponent')found=true;});return found;};
export function validateContent(input:NodeJSON,allowComponents:boolean,options:{historicalSnapshot?:boolean}={}):NodeJSON {
 const root=structuredClone(input);let size=0;
 function inspect(n:NodeJSON,depth:number) {
  if(!n||typeof n!=='object'||depth>128||++size>100000||!Object.hasOwn(catalog.nodes,n.type))throw new AccessError(422,'invalid_editor_node');
  const spec=catalog.nodes[n.type];
  if(n.attrs&&Object.keys(n.attrs).some(k=>!Object.hasOwn(spec.attrs,k)))throw new AccessError(422,'unknown_editor_attribute');
  if(n.attrs?.placeholderProjection===true)throw new AccessError(422,'placeholder_projection_not_persistable');
  if(n.type==='templateComponent'){
   if(!allowComponents)throw new AccessError(422,'daily_note_component_only');
   const d=n.attrs?.definition as any;if(!d||!['rating','slider','singleSelect','multiSelect'].includes(d.kind))throw new AccessError(422,'invalid_template_component');
   const min=d.minimum,max=d.maximum,step=d.step,choices=d.choices;
   if(![min,max,step].every(Number.isFinite)||Math.abs(min)>1e9||Math.abs(max)>1e9)throw new AccessError(422,'invalid_component_range');
   if(d.kind==='rating'&&(!Number.isInteger(min)||!Number.isInteger(max)||max<=min||max-min>49))throw new AccessError(422,'invalid_rating_range');
   if(d.kind==='slider'&&(max<=min||step<=0||step>max-min||!Number.isFinite((max-min)/step)||min+step===min||max-step===max))throw new AccessError(422,'invalid_slider_range');
   if(['singleSelect','multiSelect'].includes(d.kind)&&(!Array.isArray(choices)||!choices.length||choices.length>100||choices.some((c:any)=>typeof c.id!=='string'||!c.id||typeof c.label!=='string'||!c.label.trim())||new Set(choices.map((c:any)=>c.id)).size!==choices.length))throw new AccessError(422,'invalid_component_choices');
   const response=n.attrs?.response;
   if(response!=null){
    if(d.kind==='rating'&&(typeof response!=='number'||!Number.isInteger(response)||response<min||response>max))throw new AccessError(422,'invalid_component_response');
    if(d.kind==='slider'&&(typeof response!=='number'||!Number.isFinite(response)||response<min||response>max||Math.abs((response-min)/step-Math.round((response-min)/step))>1e-8))throw new AccessError(422,'invalid_component_response');
    if(d.kind==='singleSelect'&&!choices.some((c:any)=>c.id===response))throw new AccessError(422,'invalid_component_response');
    if(d.kind==='multiSelect'&&(!Array.isArray(response)||response.some(id=>!choices.some((c:any)=>c.id===id))))throw new AccessError(422,'invalid_component_response');
   }
  }
  // Older native builds assigned stable IDs to inline hard breaks. Preserve them,
  // but do not synthesize IDs for modern hard breaks that have none.
  if(n.type==='hardBreak'){
   const id=n.attrs?.id;if(id!=null&&(typeof id!=='string'||!id.length||id.length>256))throw new AccessError(422,'invalid_block_id');
  }else if(Object.hasOwn(spec.attrs,'id')&&n.type!=='doc'&&n.type!=='text'){
   n.attrs??={};if(n.attrs.id==null||n.attrs.id==='')n.attrs.id=newResourceID();
   if(typeof n.attrs.id!=='string'||n.attrs.id.length>256)throw new AccessError(422,'invalid_block_id');
  }
  for(const mark of n.marks??[]){
   const m=mark as {type:string;attrs?:Record<string,unknown>};
   if(!m||!Object.hasOwn(catalog.marks,m.type)||Object.keys(m.attrs??{}).some(k=>!Object.hasOwn(catalog.marks[m.type].attrs,k)))throw new AccessError(422,'invalid_editor_mark');
   if(m.type==='inlineFormat'){
    const {highlight,fontFamily,fontSize,verticalAlign}=m.attrs??{};
    if((highlight!=null&&(typeof highlight!=='string'||!/^#[0-9a-f]{6}$/i.test(highlight)))||
       (fontFamily!=null&&(typeof fontFamily!=='string'||fontFamily.length>160||!/^[\p{L}\p{N} ,'"_-]+$/u.test(fontFamily)))||
       (fontSize!=null&&(typeof fontSize!=='number'||!Number.isFinite(fontSize)||fontSize<6||fontSize>96))||
       (verticalAlign!=null&&verticalAlign!=='sub'&&verticalAlign!=='super'))throw new AccessError(422,'invalid_inline_format');
   }
  }
  if(n.content&&!Array.isArray(n.content))throw new AccessError(422,'invalid_editor_content');
  for(const child of n.content??[])inspect(child,depth+1);
  if(isPublicContentOperation()&&n.type==='tabs'&&!(n.content??[]).some(c=>c.attrs?.id===n.attrs?.activeTab))n.attrs={...n.attrs,activeTab:n.content?.[0]?.attrs?.id??null};
  if(isPublicContentOperation()&&n.type==='weekStrip'){
   const selected=n.attrs?.selectedDate;
   if(typeof selected==='string'&&!(n.content??[]).some(c=>c.attrs?.date===selected)){
    const panel:NodeJSON={type:'weekDayPanel',attrs:{date:selected},content:[{type:'paragraph'}]};
    inspect(panel,depth+1);n.content??=[];n.content.push(panel);
   }
   const dates=(n.content??[]).map(c=>c.attrs?.date);
   if(new Set(dates).size!==dates.length)throw new AccessError(422,'duplicate_calendar_date');
  }
 }
 inspect(root,0);
 // Historical snapshots are immutable recovery records. Native restore already
 // normalizes duplicate IDs; do not rewrite archived bytes during migration.
 try{if(root.type!=='doc')throw Error('root');schema.nodeFromJSON(root).check();try{indexBlocks(root);}catch(e){if(!options.historicalSnapshot||!(e instanceof Error)||e.message!=='duplicate_block_id')throw e;}}catch{throw new AccessError(422,'invalid_editor_structure');}
 return root;
}
export function emptyContent(){return validateContent({type:'doc',content:[{type:'paragraph'}]},false);}
export function analyzeContent(root:NodeJSON) {
 const fragments:string[]=[];
 const bearing=new Set(['paragraph','caption','heading','blockquote','callout','plainCallout','iconCallout','listItem','taskItem','toggleItem','inlineProperty','templateComponent','attachment','richLink','mermaidDiagram']);
 function contentText(n:NodeJSON):string{
  const a=n.attrs??{},children=(n.content??[]).map(contentText).filter(Boolean).join(' ');
  if(n.type==='text')return n.text??'';
  if(n.type==='mermaidDiagram')return typeof a.source==='string'?a.source:'';
  if(n.type==='inlineTag')return '#'+String(a.name??'');
  if(n.type==='attachment')return String((a.file as any)?.name??'');
  if(n.type==='templateComponent'){const d=a.definition as any;if(!d)return '';const ids=Array.isArray(a.response)?a.response:[a.response];return [d.label,...(typeof a.response==='number'?[String(a.response)]:(d.choices??[]).filter((c:any)=>ids.includes(c.id)).map((c:any)=>c.label))].filter(Boolean).join(' ');}
  if(n.type==='richLink'){const meta=a.metadata as any;return String(meta?.title||children||a.href||'Link');}
  if(n.type==='inlineProperty'){const p=a.property as any;if(!p)return '';let display=p.value??'';if(['select','multiSelect'].includes(p.kind))display=(p.options??[]).filter((o:any)=>(p.selectedOptionIDs??[]).includes(o.id)).map((o:any)=>o.name).join(', ');else if(p.kind==='checkbox')display=p.checked?'Checked':'Unchecked';else if(p.kind==='number'&&display)display=(p.prefix??'')+display+(p.suffix??'');else if(p.kind==='url'&&p.urlLabel)display=p.urlLabel+' '+display;return ((p.name?p.name+': ':'')+display).trim();}
  if(['gridCard','iconCallout'].includes(n.type))return [a.title,children].filter(Boolean).join(' ');
  if(n.type==='plainCallout'&&a.clipSource)return [(a.clipSource as any).title,children].filter(Boolean).join(' ');
  return children;
 }
 function visit(n:NodeJSON){
  if(n.type==='gridCard'&&typeof n.attrs?.title==='string'&&n.attrs.title.trim())fragments.push(n.attrs.title.trim());
  if(bearing.has(n.type)){const text=contentText(n).trim();if(text)fragments.push(text);return;}
  for(const child of n.content??[])visit(child);
 }
 for(const child of root.content??[])visit(child);
 const plainText=fragments.join('\n'),compact=plainText.replace(/\s+/gu,' ').trim(),wordCount=compact?compact.split(' ').length:0;
 const segment=(text:string)=>Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text),s=>s.segment);
 return {plainText,previewText:compact?segment(compact).slice(0,180).join(''):'No content yet',wordCount,characterCount:segment(plainText).length,estimatedReadingMinutes:Math.ceil(wordCount/225)};
}
export type BlockEdit={kind:'insert';parentID:string|null;index:number;node:NodeJSON}|{kind:'replace';id:string;node:NodeJSON}|{kind:'remove';id:string}|{kind:'move';id:string;parentID:string|null;index:number};
export function editBlocks(input:NodeJSON,edits:BlockEdit[],allowComponents:boolean):NodeJSON {
 const root=structuredClone(input);
 const find=(id:string)=>{const block=indexBlocks(root).find(b=>b.id===id);if(!block||!block.path.length)throw new AccessError(404,'block_not_found');return block.path;};
 const at=(path:number[])=>path.reduce((n,i)=>n.content![i],root);
 const insert=(parentID:string|null,index:number,node:NodeJSON)=>{const parent=parentID?at(find(parentID)):root;parent.content??=[];if(!Number.isInteger(index)||index<0||index>parent.content.length)throw new AccessError(422,'invalid_block_position');parent.content.splice(index,0,structuredClone(node));};
 for(const edit of edits){
  if(edit.kind==='insert'){insert(edit.parentID,edit.index,edit.node);continue;}
  const p=find(edit.id),parent=at(p.slice(0,-1)),i=p.at(-1)!,old=parent.content![i];
  if(edit.kind==='replace'){if(edit.node.type!==old.type||edit.node.attrs?.id!==edit.id)throw new AccessError(422,'block_identity_changed');parent.content![i]=structuredClone(edit.node);}
  else {
   if(edit.kind==='move'&&edit.parentID){const dest=find(edit.parentID);if(p.every((v,i)=>dest[i]===v))throw new AccessError(422,'cyclic_block_move');}
   if(isPublicContentOperation()&&edit.kind==='remove'&&old.type==='tabPanel'&&parent.type==='tabs'&&parent.attrs?.activeTab===old.attrs?.id)parent.attrs={...parent.attrs,activeTab:(parent.content![i+1]??parent.content![i-1])?.attrs?.id??null};
   parent.content!.splice(i,1);if(edit.kind==='move')insert(edit.parentID,edit.index,old);
  }
 }
 return validateContent(normalizePublicContainers(root),allowComponents);
}
