import {z} from 'zod';
import {newResourceID} from './sync-identities.js';
import type {NodeJSON} from './editor/blocks.js';
import {inAppOnlyAttributes} from './public-content-boundaries.js';
import {AccessError} from './auth/authorization.js';

export type BlockValue={type:string;id?:string;[key:string]:any};
type CodecContext={decode:(block:BlockValue)=>NodeJSON;encode:(node:NodeJSON)=>BlockValue;inline:(value:any)=>NodeJSON[];writing:(nodes:NodeJSON[])=>any;fail:(message:string)=>never};
type Description={node:string;fields:Record<string,z.ZodType>;attributes:Record<string,string>;body?:'blocks'|'inline';example:BlockValue};
const text=z.string().max(1_000_000),name=z.string().max(4096),id=z.string().min(1).max(256);
const number=z.number().finite(),size=number.min(0).max(2000),bool=z.boolean();
export const publicColor=z.string().regex(/^(?:#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|transparent)$/i);
const colors=(names:string[])=>Object.fromEntries(names.map(key=>[key,publicColor.nullable().optional()]));
const widgetColors=(names:string[])=>Object.fromEntries(names.map(key=>[key,z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional()]));
const flags=(names:string[])=>Object.fromEntries(names.map(key=>[key,bool.optional()]));
const sizes=(names:string[])=>Object.fromEntries(names.map(key=>[key,size.optional()]));
const direct=(fields:Record<string,z.ZodType>)=>Object.fromEntries(Object.keys(fields).map(key=>[key,key]));
const optional=(shape:Record<string,z.ZodType>)=>Object.fromEntries(Object.entries(shape).map(([key,value])=>[key,value.optional()]));
const object=<T extends Record<string,z.ZodType>>(shape:T)=>z.object(shape).strict();
const iso=z.string().refine(value=>/^\d{4}-\d{2}-\d{2}T/.test(value)&&/(?:Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value)),'Use an ISO date and time with a time zone.');
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{const d=new Date(value+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;});
const url=z.string().max(4096).refine(value=>{try{const u=new URL(value);return !/[\s\x00-\x1f\x7f\\]/.test(value)&&['http:','https:'].includes(u.protocol)&&!u.username&&!u.password;}catch{return false;}});
export const choiceSchema=z.union([name.min(1),object({id:id.optional(),name:name.min(1),color:z.string().regex(/^#[0-9a-f]{6}$/i).optional()})]);
export const propertyFields={kind:z.enum(['text','number','date','select','multiSelect','checkbox','url','email']),name:name.optional(),value:z.union([text,number,bool,z.array(name)]).nullable().optional(),options:z.array(choiceSchema).max(100).optional(),placeholder:name.optional(),prefix:name.optional(),suffix:name.optional(),minimum:number.nullable().optional(),maximum:number.nullable().optional(),step:number.positive().nullable().optional(),includeTime:bool.optional(),linkLabel:name.optional()};
export const checklistStyle=object({...colors(['uncheckedColor','checkedColor','crossedColor','completedTextColor']),shape:z.enum(['circle','heart','star','sparkle','starsCircle']).optional(),completionStyle:z.enum(['solid','checkmark']).optional(),animation:z.enum(['none','bounce','pulse','scale']).optional(),iconSize:number.min(8).max(64).optional(),iconSpacing:number.min(0).max(48).optional(),completedTextOpacity:number.min(0).max(1).optional(),strikethrough:bool.optional()});

const descriptions:Record<string,Description>={};
function describe(type:string,node:string,fields:Record<string,z.ZodType>,body:Description['body'],example:BlockValue,attributes=direct(fields)){
 descriptions[type]={node,fields,body,example,attributes};
}
const widget={width:z.enum(['half','full']).optional(),...widgetColors(['backgroundColor','borderColor']),borderWidth:number.int().min(0).max(8).optional()};
const moods=['miserable','upset','low','neutral','content','happy','ecstatic'] as const;
describe('moodBar','moodBar',{...widget,mood:z.enum(moods).optional(),value:number.int().min(0).max(6).optional(),...widgetColors(['barColor','buttonColor','buttonBorderColor'])},undefined,{type:'moodBar',mood:'happy',width:'half'},{...direct(widget),mood:'value',value:'value',...direct(colors(['barColor','buttonColor','buttonBorderColor']))});
describe('countdown','countdown',{...widget,title:name.optional(),targetDate:iso.nullable().optional(),...flags(['showIcon','showTitle','showTargetDate','showMonths','showWeeks','showDays','showHours','showMinutes','countUp']),completionMessage:name.optional(),...widgetColors(['titleColor','numberColor','unitLabelColor','tileColor'])},undefined,{type:'countdown',title:'My next holiday',targetDate:'2027-07-01T09:00:00-05:00',width:'half'},{...direct(widget),...Object.fromEntries(['title','targetDate','showIcon','showTitle','showTargetDate','showMonths','showWeeks','showDays','showHours','showMinutes','countUp','completionMessage','titleColor','numberColor','unitLabelColor','tileColor'].map(k=>[k,k]))});
const button=object({...widgetColors(['background','border','text']),borderWidth:number.min(0).max(8).optional(),radius:number.min(0).max(32).optional()});
const font=z.enum(['system','serif','mono','rounded','hachiMaruPop']);
const display=object({...widgetColors(['background','border','calculationColor','resultColor']),borderWidth:number.min(0).max(8).optional(),radius:number.min(0).max(32).optional(),font:font.optional(),weight:number.min(100).max(900).optional(),size:number.min(12).max(72).optional(),calculationSize:number.min(8).max(30).optional()});
describe('calculator','calculator',{...widget,cornerRadius:number.min(0).max(48).optional(),display:display.optional(),numberButtons:button.optional(),operatorButtons:button.optional(),functionButtons:button.optional(),equalsButton:button.optional(),copyButton:object(colors(['background','border','text'])).optional(),buttonFont:font.optional(),buttonWeight:number.min(100).max(900).optional(),buttonSize:number.min(10).max(40).optional(),sound:object({enabled:bool.optional(),name:z.enum(['soft','pop','tick','chime']).optional(),volume:number.min(0).max(1).optional()}).optional(),haptics:bool.optional(),value:z.string().max(80).regex(/^-?\d+(?:\.\d*)?(?:e[+-]?\d+)?$/i).refine(v=>Number.isFinite(Number(v))).optional(),calculation:name.optional()},undefined,{type:'calculator',width:'half',numberButtons:{background:'#303039',text:'#ffffff'}},{...direct(widget),cornerRadius:'cornerRadius',buttonFont:'buttonFont',buttonWeight:'buttonWeight',buttonSize:'buttonSize',haptics:'hapticsEnabled'});
descriptions.calculator.fields.error=z.enum(['divisionByZero','numberTooLarge','unavailable','invalidCalculation']).nullable().optional();
const calculatorErrors:Record<string,string>={divisionByZero:'division-zero',numberTooLarge:'overflow',unavailable:'unavailable',invalidCalculation:'invalid'};
describe('calloutRow','plainCalloutRow',{},'blocks',{type:'calloutRow',children:[{type:'callout',text:'One thought'},{type:'callout',text:'Another thought'}]});
describe('tab','tabPanel',{name:name.optional()},'blocks',{type:'tab',name:'Notes',children:[{type:'paragraph',text:'Ideas for later.'}]});
describe('calendarDay','weekDayPanel',{date:date.nullable().optional()},'blocks',{type:'calendarDay',date:'2026-12-03',children:[{type:'paragraph',text:'A quiet evening.'}]});
const tabsFields={activeTabID:id.nullable().optional(),title:name.optional(),description:name.optional(),icon:name.optional(),...flags(['showContainer','showHeader','shadow','dividerVisible']),tabBarStyle:z.enum(['filled','underlined','segmented','minimal']).optional(),alignment:z.enum(['leading','center','trailing']).optional(),...colors(['activeTabBg','activeTabText','inactiveTabBg','inactiveTabText','indicatorColor','containerBg','containerBorder','titleColor','subtitleColor']),...sizes(['borderWidth','cornerRadius','padding','outerSpacing','tabCornerRadius','tabSpacing'])};
describe('tabs','tabs',tabsFields,'blocks',{type:'tabs',children:[{type:'tab',name:'Ideas',children:[{type:'paragraph',text:'Something worth remembering.'}]}]},{...direct(tabsFields),activeTabID:'activeTab',description:'subtitle'});
const calendarFields={selectedDate:date.nullable().optional(),title:name.optional(),collapsed:bool.optional(),...colors(['inactiveTabColor','activeTabColor','navigationColor','containerBorderColor','backgroundColor','contentTextColor']),...sizes(['borderWidth','borderThickness','cornerRadius','fontSize','fontWeight','padding','spacing']),firstDayOfWeek:number.int().min(0).max(6).optional(),selectedDateBehavior:z.enum(['remember','today']).optional()};
describe('calendar','weekStrip',calendarFields,'blocks',{type:'calendar',title:'This week',children:[{type:'calendarDay',date:'2026-12-03',children:[{type:'paragraph',text:'Dinner with friends.'}]}]});
const listGridFields={...colors(['cardBackground','cardBorder','leftBackground','rightBorder']),leftFraction:number.min(10).max(90).optional()};
describe('listGrid','listGrid',listGridFields,'blocks',{type:'listGrid',children:[{type:'listGridRow',children:[{type:'listGridLabel',text:'Book'},{type:'listGridValue',text:'The Secret Garden'}]}]});
describe('listGridRow','listGridRow',{header:bool.optional(),style:z.enum(['default','filled','outlined']).nullable().optional()},'blocks',{type:'listGridRow',children:[{type:'listGridLabel',text:'Status'},{type:'listGridValue',text:'Reading'}]},{header:'isHeader',style:'rowStyle'});
describe('listGridLabel','listGridLabel',{},'inline',{type:'listGridLabel',text:'Status'});
describe('listGridValue','listGridValue',{},'inline',{type:'listGridValue',text:'Reading'});
const recordFields={...flags(['dividerVisible','showRecordTitles','labelUppercase']),...colors(['accentColor','titleColor','labelColor','valueColor','dividerColor']),...sizes(['accentWidth','titleSize','labelSize','valueSize','fieldSpacing','recordSpacing','outerSpacing'])};
describe('records','minimalFields',recordFields,'blocks',{type:'records',children:[{type:'record',children:[{type:'recordTitle',text:'Reading list'},{type:'recordField',children:[{type:'fieldLabel',text:'Author'},{type:'fieldValue',text:'Frances Hodgson Burnett'}]}]}]});
describe('record','minimalRecord',{collapsed:bool.optional()},'blocks',{type:'record',children:[{type:'recordTitle',text:'A book to remember'}]});
describe('recordTitle','minimalRecordTitle',{},'inline',{type:'recordTitle',text:'A book to remember'});
describe('recordField','minimalField',{},'blocks',{type:'recordField',children:[{type:'fieldLabel',text:'Author'},{type:'fieldValue',text:'Frances Hodgson Burnett'}]});
describe('fieldLabel','minimalFieldLabel',{},'inline',{type:'fieldLabel',text:'Author'});
describe('fieldValue','minimalFieldValue',{},'blocks',{type:'fieldValue',text:'Frances Hodgson Burnett'});
const cardFields={...flags(['collapsed','showBorder','showLabels','collapsible','hideTitle','hideDescription','hideDivider']),...colors(['backgroundColor','borderColor','dividerColor','titleColor','textColor']),...sizes(['cornerRadius','padding','borderThickness'])};
describe('informationCard','informationCard',cardFields,'blocks',{type:'informationCard',children:[{type:'cardTitle',text:'Useful details'},{type:'cardDescription',text:'For the weekend'},{type:'cardBody',children:[{type:'paragraph',text:'Bring a notebook.'}]}]});
describe('cardTitle','informationCardTitle',{},'inline',{type:'cardTitle',text:'Useful details'});
describe('cardDescription','informationCardDescription',{},'inline',{type:'cardDescription',text:'For the weekend'});
describe('cardLabel','informationCardLabel',{},'inline',{type:'cardLabel',text:'Remember'});
describe('cardBody','informationCardBody',{},'blocks',{type:'cardBody',text:'Bring a notebook.'});
describe('attachment','attachment',{attachmentID:id.optional(),display:z.enum(['auto','inline','fullWidth','card','preview','player']).optional(),widthPercent:number.min(10).max(100).nullable().optional()},undefined,{type:'attachment',attachmentID:'uploaded-file-id'},{display:'displayMode',widthPercent:'widthPercent'});
describe('tag','inlineTag',{name:name.min(1),tagID:id.nullable().optional()},undefined,{type:'tag',name:'journal'});
describe('property','inlineProperty',{...propertyFields,kind:z.enum(['text','number','date','select','multiSelect','checkbox','url']).optional()},undefined,{type:'property',kind:'checkbox',name:'Read today',value:true},{});
describe('linkPreview','richLink',{url:url.optional(),title:name.optional(),description:name.optional(),siteName:name.optional(),imageURL:url.nullable().optional(),iconURL:url.nullable().optional(),font:name.nullable().optional(),layout:z.enum(['small','regular','card']).optional()},'inline',{type:'linkPreview',url:'https://example.com/reading',text:'A reading guide'},{url:'href',layout:'layout',font:'blockFont'});
describe('diagram','mermaidDiagram',{source:z.string().max(50000).optional(),theme:z.enum(['auto','default','dark','forest','neutral','base']).optional(),display:z.enum(['preview','source','split']).optional(),...colors(['backgroundColor','borderColor']),borderWidth:number.min(0).max(8).optional(),cornerRadius:number.min(0).max(48).optional(),padding:number.min(0).max(48).optional(),width:number.min(25).max(100).optional(),height:number.min(0).max(1200).optional(),alignment:z.enum(['left','center','right']).optional()},undefined,{type:'diagram',source:'flowchart LR\n  Idea --> Plan --> Done'},{source:'source',theme:'theme',display:'displayMode',...direct(colors(['backgroundColor','borderColor'])),...direct(sizes(['borderWidth','cornerRadius','padding','width','height'])),alignment:'alignment'});
const componentFields={label:name.optional(),minimum:number.optional(),maximum:number.optional(),step:number.positive().optional(),minimumLabel:name.optional(),maximumLabel:name.optional(),choices:z.array(choiceSchema).max(100).optional(),value:z.union([number,name,z.array(name)]).nullable().optional()};
for(const type of ['rating','slider','singleSelect','multiSelect'])describe(type,'templateComponent',componentFields,undefined,type==='rating'?{type,label:'How was today?',minimum:1,maximum:5,value:4}:type==='slider'?{type,label:'Energy',minimum:0,maximum:100,value:70}:{type,label:'Today felt',choices:['Quiet','Busy','Joyful'],value:type==='multiSelect'?['Quiet','Joyful']:'Quiet'},{});

// Ranges below come from the editor setting sanitizers, not generic size fields.
for(const key of ['icon','imageID','originalIconColors','iconColor']){delete descriptions.countdown.fields[key];delete descriptions.countdown.attributes[key];}
descriptions.countdown.fields.title=z.string().max(240).optional();
descriptions.countdown.fields.completionMessage=z.string().max(1000).optional();
const limits:Record<string,Record<string,[number,number]>>={
 tabs:{borderWidth:[0,8],cornerRadius:[0,40],padding:[0,40],outerSpacing:[0,40],tabCornerRadius:[0,24],tabSpacing:[0,32]},
 calendar:{borderWidth:[0,20],borderThickness:[0,8],cornerRadius:[0,48],fontSize:[10,24],fontWeight:[400,900],padding:[0,32],spacing:[0,32]},
 records:{accentWidth:[1,8],titleSize:[14,32],labelSize:[9,18],valueSize:[11,22],fieldSpacing:[0,32],recordSpacing:[0,48],outerSpacing:[0,40]},
 listGrid:{leftFraction:[20,80]},
 informationCard:{cornerRadius:[0,32],padding:[8,36],borderThickness:[1,12]}
};
for(const [type,fields]of Object.entries(limits))for(const [key,[min,max]]of Object.entries(fields))descriptions[type].fields[key]=number.int().min(min).max(max).optional();
for(const key of ['title','description','icon'])descriptions.tabs.fields[key]=z.string().max(240).optional();
descriptions.calendar.fields.title=z.string().max(240).optional();
descriptions.linkPreview.fields.title=z.string().max(320).optional();
descriptions.linkPreview.fields.description=z.string().max(640).optional();
descriptions.linkPreview.fields.siteName=z.string().max(120).optional();
for(const type of ['tabs','records','listGrid'])for(const key of Object.keys(descriptions[type].fields))if(/Color$|Bg$|Text$|Background$|Border$/.test(key))descriptions[type].fields[key]=z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i).nullable().optional();
for(const key of Object.keys(calendarFields))if(key.endsWith('Color'))descriptions.calendar.fields[key]=z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional();
for(const key of ['backgroundColor','borderColor','dividerColor','titleColor','textColor'])descriptions.informationCard.fields[key]=z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional();
descriptions.calculator.fields.copyButton=object(widgetColors(['background','border','text'])).optional();

export function customBlockSchemas(base:Record<string,z.ZodType>,writing:Record<string,z.ZodType>,children:z.ZodType){
 const namedWriting={title:text.optional(),richTitle:writing.richText,description:text.optional(),richDescription:writing.richText,label:text.optional(),richLabel:writing.richText};
 const row=object({...base,label:text.optional(),richLabel:writing.richText,value:text.optional(),richValue:writing.richText,header:bool.optional(),style:z.enum(['default','filled','outlined']).nullable().optional()});
 const field=object({...base,label:text.optional(),richLabel:writing.richText,...writing,children:children.optional()});
 const record=object({...base,title:text.optional(),richTitle:writing.richText,collapsed:bool.optional(),fields:z.array(field).max(200).optional()});
 return Object.entries(descriptions).map(([type,d])=>{
  const fields:Record<string,z.ZodType>={...base,...d.fields};
  if(d.body)Object.assign(fields,writing);
  if(d.body==='blocks')fields.children=children.optional();
  switch(type){
   case 'informationCard':Object.assign(fields,namedWriting);break;
   case 'listGrid':fields.rows=z.array(row).min(1).max(1000).optional();break;
   case 'listGridRow':Object.assign(fields,row.shape);break;
   case 'records':fields.records=z.array(record).min(1).max(1000).optional();break;
   case 'record':Object.assign(fields,record.shape);break;
   case 'recordField':Object.assign(fields,field.shape);break;
   case 'tabs':fields.tabs=z.array(object({...base,name,children})).min(1).max(100).optional();break;
   case 'calendar':fields.days=z.array(object({...base,date:date.nullable(),children})).min(1).max(366).optional();break;
  }
  return object({...fields,type:z.literal(type)});
 });
}
export const customBlockTypes=Object.keys(descriptions);
export const customEditorNodeTypes=[...new Set(Object.values(descriptions).map(d=>d.node))];
const structuredPublicFields:Record<string,string[]>={tabs:['tabs'],calendar:['days'],listGrid:['rows'],listGridRow:['label','richLabel','value','richValue'],records:['records'],record:['title','richTitle','fields'],recordField:['label','richLabel','text','richText','children'],informationCard:['title','richTitle','description','richDescription','label','richLabel','text','richText','children']};
export const customPublicFields=Object.fromEntries(Object.entries(descriptions).map(([type,d])=>{
 const writingFields=d.body?['text','richText',...(d.body==='blocks'?['children']:[])]:[];
 const fields=new Set([...Object.keys(d.fields),...(structuredPublicFields[type]??writingFields)]);
 return [type,[...fields]] as const;
}));
const semanticExamples:Record<string,BlockValue>={
 tabs:{type:'tabs',tabs:[{name:'Ideas',children:[{type:'paragraph',text:'Something worth remembering.'}]}]},
 calendar:{type:'calendar',title:'This week',days:[{date:'2026-12-03',children:[{type:'paragraph',text:'Dinner with friends.'}]}]},
 listGrid:{type:'listGrid',rows:[{label:'Book',value:'The Secret Garden'},{label:'Status',value:'Reading'}]},
 records:{type:'records',records:[{title:'Reading list',fields:[{label:'Author',text:'Frances Hodgson Burnett'}]}]},
 informationCard:{type:'informationCard',title:'Useful details',description:'For the weekend',children:[{type:'paragraph',text:'Bring a notebook.'}]}
};
export const customContentExamples=Object.entries(descriptions).map(([type,d])=>semanticExamples[type]??d.example);
export function customHandledAttributes(node:string){
 const d=Object.values(descriptions).find(d=>d.node===node);if(!d)return;
 const extra:Record<string,string[]>={calculator:['state','displayBackground','displayBorder','displayBorderWidth','displayRadius','calculationColor','resultColor','displayFont','displayWeight','displaySize','calculationSize','numberBackground','numberBorder','numberText','numberBorderWidth','numberRadius','operatorBackground','operatorBorder','operatorText','operatorBorderWidth','operatorRadius','functionBackground','functionBorder','functionText','functionBorderWidth','functionRadius','equalsBackground','equalsBorder','equalsText','equalsBorderWidth','equalsRadius','copyBackground','copyBorder','copyText','soundEnabled','sound','volume'],attachment:['file'],inlineProperty:['property'],templateComponent:['definition','response'],richLink:['metadata','sourceType','sourceLevel']};
 return [...Object.values(d.attributes),...(extra[node]??[]),...(inAppOnlyAttributes[node]??[])];
}
function options(values:any[],previous:any[]=[]){return values.map(v=>{
 const name=typeof v==='string'?v:v.name,old=previous.find(p=>typeof v!=='string'&&v.id?p.id===v.id:(p.name??p.label)===name);
 if(typeof v!=='string'&&v.id&&!old)throw new AccessError(422,'existing_option_id_required');
 return {id:old?.id??newResourceID(),name,color:(typeof v==='object'?v.color:undefined)??old?.color??'#2EC5F4'};
});}
export function decodeProperty(b:any,previous:any={},fail:CodecContext['fail']){
 const choices=options(b.options??previous.options??[],previous.options??[]),kind=b.kind??previous.kind??'text';
 if(new Set(choices.map(c=>c.id)).size!==choices.length)fail('Use distinct options. Retain an existing option ID only once.');
 const value=Object.hasOwn(b,'value')?b.value:undefined;
 const result:any={...previous,kind,name:b.name??previous.name??'',options:choices};
 for(const key of ['placeholder','prefix','suffix','includeTime'])if(Object.hasOwn(b,key))result[key]=b[key];
 for(const key of ['minimum','maximum','step'])if(Object.hasOwn(b,key))result[key]=b[key]==null?'':String(b[key]);
 if(Object.hasOwn(b,'linkLabel'))result.urlLabel=b.linkLabel;
 if(value!==undefined){
  if(kind==='checkbox'){if(typeof value!=='boolean'&&value!==null)fail('A checkbox value must be true or false.');result.checked=value===true;result.value='';}
  else if(kind==='select'||kind==='multiSelect'){
   const selected=value==null?[]:Array.isArray(value)?value:[value];
   if(kind==='select'&&selected.length>1)fail('Choose one option for a single-select field.');
   result.selectedOptionIDs=selected.map(v=>{const match=choices.filter(c=>c.id===v||c.name===v);if(match.length!==1)fail('Choose an existing, unambiguous option name or ID.');return match[0].id;});result.value='';
  }else{if(value!==null&&typeof value!=='string'&&typeof value!=='number')fail('Use text, a number or null for this field.');result.value=value==null?'':String(value);}
 }
 result.value??='';result.checked??=false;result.selectedOptionIDs??=[];
 result.selectedOptionIDs=result.selectedOptionIDs.filter((id:string)=>choices.some(c=>c.id===id));
 for(const key of ['placeholder','prefix','suffix','minimum','maximum','step','urlLabel'])result[key]??='';result.includeTime??=false;
 if(result.minimum!==''&&result.maximum!==''&&Number(result.minimum)>Number(result.maximum))fail('The minimum must not exceed the maximum.');
 if(kind==='number'&&result.value!==''&&(!Number.isFinite(Number(result.value))||result.minimum!==''&&Number(result.value)<Number(result.minimum)||result.maximum!==''&&Number(result.value)>Number(result.maximum)))fail('Use a number inside the configured range.');
 if(kind==='number'&&result.value!==''&&Number(result.step)>0&&Math.abs((Number(result.value)-Number(result.minimum||0))/Number(result.step)-Math.round((Number(result.value)-Number(result.minimum||0))/Number(result.step)))>1e-8)fail('Use a number matching the configured increment.');
 if(kind==='email'&&result.value&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.value))fail('Use a complete email address.');
 if(kind==='url'&&result.value){try{const target=new URL(/^[a-z][a-z0-9+.-]*:/i.test(result.value)?result.value:'https://'+result.value);if(!['http:','https:'].includes(target.protocol)||target.username||target.password||/\s/.test(result.value))throw Error();}catch{fail('Use a valid web address.');}}
 if(kind==='date'&&result.value){const value=String(result.value),stamp=new Date(value.length===10?value+'T12:00:00Z':value+':00Z');if(!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(value)||!Number.isFinite(stamp.getTime())||stamp.toISOString().slice(0,value.length)!==value)fail('Use a date such as 2027-01-04, with T09:00 when a time is included.');}
 return result;
}
export function encodeProperty(p:any){
 const result:any={kind:p.kind??'text',name:p.name??'',value:p.kind==='checkbox'?p.checked===true:['select','multiSelect'].includes(p.kind)?(p.selectedOptionIDs??[]):p.kind==='number'&&p.value!==''?Number(p.value):p.value??'',options:(p.options??[]).map((v:any)=>({id:v.id,name:v.name,color:v.color}))};
 if(p.kind==='select')result.value=result.value[0]??null;
 for(const key of ['placeholder','prefix','suffix','includeTime'])if(p[key]!=null)result[key]=p[key];
 for(const key of ['minimum','maximum','step'])if(p[key]!=null&&p[key]!=='')result[key]=Number(p[key]);
 if(p.urlLabel)result.linkLabel=p.urlLabel;
 return result;
}
export function decodeCustomBlock(b:BlockValue,c:CodecContext,previous?:NodeJSON):NodeJSON|undefined{
 const d=descriptions[b.type];if(!d)return;
 if(b.type==='tabs'&&b.activeTabID!=null&&!previous?.content?.some(n=>n.attrs?.id===b.activeTabID))c.fail('Choose a tab ID returned from this existing Tabs block. Select a default tab after creating the block.');
 if(b.type==='diagram'&&b.source!==undefined&&(/%%\s*\{|^\s*(?:\uFEFF)?---(?:\r?\n|$)/u.test(b.source)||/\b(?:img|image)\s*:|\burl\s*\(|@import\b/i.test(b.source)))c.fail('Use Mermaid source without configuration directives or external resources.');
 const a:any={...(b.id?{id:b.id}:{})};
 for(const [field,attribute]of Object.entries(d.attributes))if(Object.hasOwn(b,field))a[attribute]=b[field];
 if(b.type==='moodBar'&&b.mood){const value=moods.indexOf(b.mood);if(b.value!==undefined&&b.value!==value)c.fail('Choose either a mood name or the matching mood value.');a.value=value;}
 let content:NodeJSON[]|undefined;
 if(d.body==='blocks')content=b.children?b.children.map(c.decode):[{type:'paragraph',content:c.inline(b)}];
 if(d.body==='inline')content=c.inline(b);
 if(['listGridLabel','listGridValue'].includes(b.type))content=[{type:'paragraph',content}];
 const inlinePart=(type:string,key:string,richKey:string)=>({type,content:c.inline({text:b[key]??'',...(b[richKey]?{richText:b[richKey]}:{})})});
 if(b.type==='tabs'&&!b.tabs&&!b.children)content=[c.decode({type:'tab',name:'Tab 1',children:[{type:'paragraph',text:''}]})];
 if(b.type==='calendar'&&!b.days&&!b.children)content=[c.decode({type:'calendarDay',date:b.selectedDate??new Date().toISOString().slice(0,10),children:[{type:'paragraph',text:''}]})];
 if(b.type==='listGrid'&&!b.rows&&!b.children)content=[c.decode({type:'listGridRow',label:'',value:''})];
 if(b.type==='records'&&!b.records&&!b.children)content=[c.decode({type:'record',title:'Untitled Record',fields:[]})];
 if(b.type==='tabs'&&b.tabs)content=b.tabs.map((tab:any)=>c.decode({...tab,type:'tab'}));
 if(b.type==='calendar'&&b.days)content=b.days.map((day:any)=>c.decode({...day,type:'calendarDay'}));
 if(b.type==='listGrid'&&b.rows)content=b.rows.map((row:any)=>c.decode({...row,type:'listGridRow'}));
 if(b.type==='listGridRow'&&!b.children){
  content=[{type:'listGridLabel',content:[{type:'paragraph',content:c.inline({text:b.label??'',...(b.richLabel?{richText:b.richLabel}:{})})}]},{type:'listGridValue',content:[{type:'paragraph',content:c.inline({text:b.value??'',...(b.richValue?{richText:b.richValue}:{})})}]}];
  if(previous){if(!Object.hasOwn(b,'label')&&!b.richLabel)content[0]=structuredClone(previous.content![0]);if(!Object.hasOwn(b,'value')&&!b.richValue)content[1]=structuredClone(previous.content![1]);}
 }
 if(b.type==='records'&&b.records)content=b.records.map((record:any)=>c.decode({...record,type:'record'}));
 if(b.type==='record'&&!b.children){content=[inlinePart('minimalRecordTitle','title','richTitle'),...(b.fields??[]).map((field:any)=>c.decode({...field,type:'recordField'}))];if(previous){if(!Object.hasOwn(b,'title')&&!b.richTitle)content[0]=structuredClone(previous.content![0]);if(!b.fields)content.push(...structuredClone(previous.content?.slice(1)??[]));}}
 if(b.type==='recordField'&&!b.children?.some((v:any)=>v.type==='fieldLabel')){
  const value={type:'minimalFieldValue',content:b.children?.length?b.children.map(c.decode):[{type:'paragraph',content:c.inline(b)}]};
  content=[inlinePart('minimalFieldLabel','label','richLabel'),value];
  if(previous){if(!Object.hasOwn(b,'label')&&!b.richLabel)content[0]=structuredClone(previous.content![0]);if(!b.children&&!Object.hasOwn(b,'text')&&!b.richText)content[1]=structuredClone(previous.content![1]);}
 }
 if(b.type==='informationCard'&&!b.children?.some((v:any)=>v.type==='cardTitle')){
  const body:NodeJSON={type:'informationCardBody',content:[...(b.label||b.richLabel?[inlinePart('informationCardLabel','label','richLabel')]:[]),...(b.children?.length?b.children.map(c.decode):[{type:'paragraph',content:c.inline(b)}])]};
  content=[inlinePart('informationCardTitle','title','richTitle'),inlinePart('informationCardDescription','description','richDescription'),body];
  if(previous){if(!Object.hasOwn(b,'title')&&!b.richTitle)content[0]=structuredClone(previous.content![0]);if(!Object.hasOwn(b,'description')&&!b.richDescription)content[1]=structuredClone(previous.content![1]);
   if(!Object.hasOwn(b,'label')&&!b.richLabel&&!b.children?.some((v:any)=>v.type==='cardLabel'))body.content=[...structuredClone(previous.content?.[2]?.content?.filter(n=>n.type==='informationCardLabel')??[]),...body.content!.filter(n=>n.type!=='informationCardLabel')];
   if(!b.children&&!Object.hasOwn(b,'text')&&!b.richText)body.content=[...(Object.hasOwn(b,'label')||b.richLabel?body.content!.filter(n=>n.type==='informationCardLabel'):structuredClone(previous.content?.[2]?.content?.filter(n=>n.type==='informationCardLabel')??[])),...structuredClone(previous.content?.[2]?.content?.filter(n=>n.type!=='informationCardLabel')??[])];
  }
 }
 if(b.type==='calculator'){
  const groups:Record<string,string>={numberButtons:'number',operatorButtons:'operator',functionButtons:'function',equalsButton:'equals',copyButton:'copy'};
  for(const [group,prefix]of Object.entries(groups))for(const [key,value]of Object.entries(b[group]??{}))a[prefix+key[0].toUpperCase()+key.slice(1)]=value;
  const displayMap:Record<string,string>={background:'displayBackground',border:'displayBorder',borderWidth:'displayBorderWidth',radius:'displayRadius',calculationColor:'calculationColor',resultColor:'resultColor',font:'displayFont',weight:'displayWeight',size:'displaySize',calculationSize:'calculationSize'};
  for(const [key,value]of Object.entries(b.display??{}))a[displayMap[key]]=value;
  for(const [key,attribute]of Object.entries({enabled:'soundEnabled',name:'sound',volume:'volume'}))if(Object.hasOwn(b.sound??{},key))a[attribute]=b.sound[key];
  if(Object.hasOwn(b,'value')||Object.hasOwn(b,'calculation')){const old:any=previous?.attrs?.state,value=b.value??old?.result??'0',calculation=b.calculation??old?.calculation??'';a.state=old&&old.result===value&&old.calculation===calculation?old:{entry:value,result:value,calculation,accumulator:null,operation:null,waiting:false,evaluated:false,error:'',repeatOperation:null,repeatOperand:null};}
  if(Object.hasOwn(b,'error')){const old:any=previous?.attrs?.state;a.state={...(a.state??old??{entry:'0',result:'0',calculation:'',accumulator:null,operation:null,waiting:false,evaluated:false,repeatOperation:null,repeatOperand:null}),error:b.error==null?'':calculatorErrors[b.error]};}
 }
 if(b.type==='attachment'){const attachmentID=b.attachmentID??(previous?.attrs?.file as any)?.attachmentID;if(!attachmentID)c.fail('Choose an existing uploaded attachment.');a.file={attachmentID};}
 if(b.type==='property')a.property=decodeProperty(b,previous?.attrs?.property,c.fail);
 if(b.type==='linkPreview'){
  if(!b.url&&!previous?.attrs?.href)c.fail('Provide the web address for this link preview.');
  const old:any=b.url===undefined||b.url===previous?.attrs?.href?previous?.attrs?.metadata:undefined;a.metadata={...old};
  for(const [key,attribute]of Object.entries({title:'title',description:'description',siteName:'site',imageURL:'image',iconURL:'favicon'}))if(Object.hasOwn(b,key))a.metadata[attribute]=b[key];
 }
 if(d.node==='templateComponent'){
  const old:any=previous?.attrs?.definition,kind=b.type;
  const choices=options(b.choices??old?.choices?.map((v:any)=>({id:v.id,name:v.label}))??[],old?.choices??[]).map(v=>({id:v.id,label:v.name}));
  const definition:any={...old,kind,label:b.label??old?.label??'',minimum:b.minimum??old?.minimum??(kind==='slider'?0:1),maximum:b.maximum??old?.maximum??(kind==='slider'?100:5),step:b.step??old?.step??1,minimumLabel:b.minimumLabel??old?.minimumLabel??'',maximumLabel:b.maximumLabel??old?.maximumLabel??'',choices};
  a.definition=definition;a.response=Object.hasOwn(b,'value')?b.value:previous?.attrs?.response??null;
  if(kind==='singleSelect'||kind==='multiSelect'){
   if(!choices.length||new Set(choices.map(v=>v.id)).size!==choices.length)c.fail('Add distinct named choices.');
   const selected=a.response==null?[]:Array.isArray(a.response)?a.response:[a.response];
   const values=selected.map((value:any)=>{const found=choices.filter(v=>v.id===value||v.label===value);if(found.length!==1)c.fail('Choose an existing, unambiguous choice name or ID.');return found[0].id;});
   if(kind==='singleSelect'&&values.length>1)c.fail('Choose one response.');a.response=kind==='singleSelect'?values[0]??null:values;
  }
 }
 if(content?.length===0&&['tabPanel','weekDayPanel','minimalFieldValue','informationCardBody'].includes(d.node))content=[{type:'paragraph',content:[]}];
 return {type:d.node,attrs:a,...(content?{content}:{} )};
}
export function encodeCustomBlock(node:NodeJSON,c:CodecContext):BlockValue|undefined{
 const a:any=node.attrs??{};
 const entry=Object.entries(descriptions).find(([type,d])=>d.node===node.type&&(node.type!=='templateComponent'||type===a.definition?.kind));
 if(!entry)return;
 const [type,d]=entry,result:BlockValue={type,...(a.id?{id:a.id}:{})};
 for(const [field,attribute]of Object.entries(d.attributes))if(a[attribute]!=null)result[field]=a[attribute];
 if(type==='moodBar')result.mood=moods[Number(a.value??3)];
 if(type==='calendarDay')result.date=a.date??null;
 if(d.body==='blocks')result.children=(node.content??[]).map(c.encode);
 if(d.body==='inline')Object.assign(result,c.writing(['listGridLabel','listGridValue'].includes(type)?node.content?.[0]?.content??[]:node.content??[]));
 const putWriting=(key:string,richKey:string,nodes:NodeJSON[])=>{const value=c.writing(nodes);if(value.richText)result[richKey]=value.richText;else result[key]=value.text;};
 if(type==='tabs'){result.tabs=result.children.map(({type,...tab}:BlockValue)=>tab);delete result.children;}
 if(type==='calendar'){result.days=result.children.map(({type,...day}:BlockValue)=>day);delete result.children;}
 if(type==='listGrid'){result.rows=result.children.map(({type,...row}:BlockValue)=>row);delete result.children;}
 if(type==='listGridRow'){putWriting('label','richLabel',node.content?.[0]?.content?.[0]?.content??[]);putWriting('value','richValue',node.content?.[1]?.content?.[0]?.content??[]);delete result.children;}
 if(type==='records'){result.records=result.children.map(({type,...record}:BlockValue)=>record);delete result.children;}
 if(type==='record'){putWriting('title','richTitle',node.content?.[0]?.content??[]);result.fields=(node.content??[]).slice(1).map(c.encode).map(({type,...field})=>field);delete result.children;}
 if(type==='recordField'){putWriting('label','richLabel',node.content?.[0]?.content??[]);result.children=(node.content?.[1]?.content??[]).map(c.encode);}
 if(type==='informationCard'){
  putWriting('title','richTitle',node.content?.[0]?.content??[]);putWriting('description','richDescription',node.content?.[1]?.content??[]);
  const body=node.content?.[2]?.content??[],label=body.find(n=>n.type==='informationCardLabel');if(label)putWriting('label','richLabel',label.content??[]);
  result.children=body.filter(n=>n.type!=='informationCardLabel').map(c.encode);
 }
 if(type==='calculator'){
  for(const [group,prefix]of Object.entries({numberButtons:'number',operatorButtons:'operator',functionButtons:'function',equalsButton:'equals',copyButton:'copy'}))result[group]=Object.fromEntries(['background','border','text',...(group==='copyButton'?[]:['borderWidth','radius'])].map(key=>[key,a[prefix+key[0].toUpperCase()+key.slice(1)]]).filter(([,value])=>value!=null));
  result.display=Object.fromEntries(Object.entries({background:'displayBackground',border:'displayBorder',borderWidth:'displayBorderWidth',radius:'displayRadius',calculationColor:'calculationColor',resultColor:'resultColor',font:'displayFont',weight:'displayWeight',size:'displaySize',calculationSize:'calculationSize'}).map(([key,attr])=>[key,a[attr]]).filter(([,value])=>value!=null));
  result.sound={enabled:a.soundEnabled??false,name:a.sound??'soft',volume:a.volume??0.4};result.value=a.state?.result??'0';result.calculation=a.state?.calculation??'';
  result.error=Object.entries(calculatorErrors).find(([,value])=>value===a.state?.error)?.[0]??null;
 }
 if(type==='attachment')result.attachmentID=a.file?.attachmentID??c.fail('This file needs an attachment record before it can be exported.');
 if(type==='property')Object.assign(result,encodeProperty(a.property??{}));
 if(type==='linkPreview')for(const [key,attribute]of Object.entries({title:'title',description:'description',siteName:'site',imageURL:'image',iconURL:'favicon'}))if(a.metadata?.[attribute]!=null)result[key]=a.metadata[attribute];
 if(d.node==='templateComponent'){
  for(const key of ['label','minimum','maximum','step','minimumLabel','maximumLabel'])if(a.definition?.[key]!=null)result[key]=a.definition[key];
  result.choices=(a.definition?.choices??[]).map((v:any)=>({id:v.id,name:v.label}));result.value=a.response??null;
 }
 return result;
}
