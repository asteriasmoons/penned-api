import {z} from 'zod';
import {lexer, type Token, type Tokens} from 'marked';
import {AccessError} from './auth/authorization.js';
import type {NodeJSON} from './editor/blocks.js';
import {readFileSync} from 'node:fs';
import {customBlockSchemas,customBlockTypes,customEditorNodeTypes,customHandledAttributes,decodeCustomBlock,encodeCustomBlock,checklistStyle,publicColor,customContentExamples} from './public-content-custom.js';
import {publicContentView,preserveInAppContent} from './public-content-boundaries.js';

export const contentFormats=['text','markdown','blocks'] as const;
export type ContentFormat=typeof contentFormats[number];
export class PublicContentError extends AccessError {
 constructor(code:string,public publicMessage:string,public field='content'){super(422,code);}
}
function invalid(message:string,field='content'):never{throw new PublicContentError('invalid_public_content',message,field);}
function unsupported(message:string):never{throw new PublicContentError('unsupported_content_conversion',message);}
const own=(value:object,key:string)=>Object.hasOwn(value,key);
const registered=JSON.parse(readFileSync(new URL('./editor/registered-schema.json',import.meta.url),'utf8')) as {nodes:Record<string,{attrs:Record<string,{default?:unknown}>}>;marks:Record<string,{attrs:Record<string,{default?:unknown}>}>};
const color=publicColor;
const identifier=z.string().min(1).max(256);
const writing=z.string().max(1_000_000);
const alignment=z.enum(['left','center','right','justify']);
const safeLink=z.string().max(4096).refine(value=>{
 try{const url=new URL(value);return !/[\s\x00-\x1f\x7f\\]/.test(value)&&['https:','http:','mailto:','tel:'].includes(url.protocol)&&!url.username&&!url.password;}catch{return false;}
},'Use an http, https, mailto or tel link.');
const textColor=z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i);
const gradient=z.object({start:textColor,end:textColor,angle:z.number().finite()}).strict();
const runSchema=z.object({text:writing.default(''),tag:z.string().min(1).max(4096).optional(),bold:z.boolean().optional(),italic:z.boolean().optional(),underline:z.boolean().optional(),strike:z.boolean().optional(),code:z.boolean().optional(),link:safeLink.optional(),linkTitle:z.string().max(4096).optional(),color:textColor.optional(),gradient:gradient.optional(),highlight:z.string().regex(/^#[0-9a-f]{6}$/i).optional(),fontFamily:z.string().max(160).regex(/^[\p{L}\p{N} ,'"_-]+$/u).optional(),fontSize:z.number().min(6).max(96).optional(),verticalAlign:z.enum(['sub','super']).optional()}).strict().refine(run=>!run.linkTitle||!!run.link,'A link title requires a link.').refine(run=>!run.tag||Object.keys(run).every(key=>key==='tag'||key==='text'&&run.text===''),'A tag segment cannot include writing or text styling.');
export type PublicTextRun=z.infer<typeof runSchema>;
export type PublicBlock={type:string;id?:string;[key:string]:unknown};
const identity={id:identifier.optional(),textAlignment:alignment.nullable().optional(),indent:z.number().int().min(0).max(12).optional(),templatePlaceholder:z.object({enabled:z.boolean().optional(),guidance:z.string().max(4096).nullable().optional()}).strict().optional()};
const textFields={text:writing.optional(),richText:z.array(runSchema).max(10000).optional()};
const layout={alignment:alignment.nullable().optional(),indent:z.number().int().min(0).max(12).optional()};
const leaf={...identity,...textFields,...layout,font:z.string().max(160).nullable().optional()};
const children=z.lazy(()=>z.array(publicBlockSchema).max(10000));
const itemFields={...identity,...textFields,children:children.optional(),leadingBlock:z.lazy(()=>publicBlockSchema).optional(),checked:z.boolean().optional(),crossed:z.boolean().optional(),appearance:checklistStyle.nullable().optional(),taskID:identifier.optional()};
const listItem=z.union([writing,z.object(itemFields).strict()]);
const cellFields={...identity,...textFields,children:children.optional(),header:z.boolean().optional(),columnSpan:z.number().int().min(1).max(200).optional(),rowSpan:z.number().int().min(1).max(200).optional(),columnWidths:z.array(z.number().positive()).nullable().optional(),backgroundColor:color.nullable().optional(),textColor:color.nullable().optional(),alignment:alignment.optional(),font:z.string().max(160).nullable().optional(),bold:z.boolean().nullable().optional(),italic:z.boolean().optional(),strike:z.boolean().optional(),code:z.boolean().optional(),formula:writing.nullable().optional(),result:z.union([z.string(),z.number(),z.boolean()]).nullable().optional(),format:z.enum(['text','number','currency','percent','date']).optional(),decimals:z.number().int().min(0).max(20).optional(),currency:z.string().max(8).optional()};
const cell=z.union([writing,z.object(cellFields).strict()]);
const photo=z.object({id:identifier,imageURL:z.string().url().refine(v=>new URL(v).protocol==='https:'&&new URL(v).host==='images.unsplash.com'),thumbURL:z.string().url().optional(),photographer:z.string().max(4096).optional(),photographerURL:z.string().url().optional(),sourceURL:z.string().url().optional()}).strict();
const headingLabel=z.object({presentation:z.enum(['text','label']).optional(),shape:z.enum(['ribbon','pill','framed','rectangular','scalloped','plaque','banner']).optional(),style:z.enum(['filled','glass','textured','outline']).optional(),font:z.string().max(160).optional(),alignment:z.enum(['left','center','right']).optional(),textColor:color.optional(),backgroundColor:color.optional(),borderColor:color.optional(),borderThickness:z.number().int().min(0).max(6).optional(),accentColor:color.optional(),iconEnabled:z.boolean().optional(),icon:z.string().regex(/^(?:sf:)?[\w.+-]{1,120}$/).optional(),iconColor:color.optional()}).strict();
// This is an intentionally selected public contract, never a projection of the
// registered editor definition. Additional block families need explicit codecs.
export const publicBlockSchema:z.ZodType<PublicBlock>=z.lazy(()=>z.union([
 z.object({type:z.literal('paragraph'),...leaf}).strict(),
 z.object({type:z.literal('caption'),...leaf}).strict(),
 z.object({type:z.literal('heading'),...leaf,level:z.number().int().min(1).max(6).optional(),label:headingLabel.nullable().optional()}).strict(),
 z.object({type:z.literal('bulletedList'),...identity,items:z.array(listItem).min(1).max(10000).optional()}).strict(),
 z.object({type:z.literal('numberedList'),...identity,start:z.number().int().min(1).optional(),numberFormat:z.enum(['1','a','A','i','I']).nullable().optional(),items:z.array(listItem).min(1).max(10000).optional()}).strict(),
 z.object({type:z.literal('checklist'),...identity,appearance:checklistStyle.nullable().optional(),items:z.array(listItem).min(1).max(10000).optional()}).strict(),
 z.object({type:z.literal('listItem'),...itemFields}).strict(),
 z.object({type:z.literal('checklistItem'),...itemFields}).strict(),
 z.object({type:z.literal('quote'),...identity,...layout,...textFields,children:children.optional(),color:color.nullable().optional()}).strict(),
 z.object({type:z.literal('callout'),...identity,...layout,...textFields,children:children.optional(),backgroundColor:color.nullable().optional(),textColor:color.nullable().optional(),widthPercent:z.number().min(1).max(100).nullable().optional(),minimumHeight:z.number().min(0).max(2000).nullable().optional(),source:z.object({url:safeLink,title:z.string().max(4096).optional(),attachmentID:identifier.optional()}).strict().nullable().optional()}).strict(),
 z.object({type:z.literal('iconCallout'),...identity,...layout,...textFields,children:children.optional(),title:z.string().max(4096).optional(),backgroundColor:color.optional(),titleColor:color.nullable().optional(),textColor:color.nullable().optional(),collapsible:z.boolean().optional(),collapsed:z.boolean().optional(),collapseColor:color.nullable().optional()}).strict(),
 z.object({type:z.literal('gridCard'),...identity,...textFields,children:children.optional(),title:z.string().max(4096).optional(),backgroundColor:color.optional(),titleColor:color.nullable().optional(),textColor:color.nullable().optional(),alignment:z.enum(['left','center','right']).optional(),width:z.enum(['half','full']).optional(),height:z.number().int().min(100).max(1600).optional()}).strict(),
 z.object({type:z.literal('toggle'),...identity,...textFields,leadingBlock:z.lazy(()=>publicBlockSchema).optional(),children:children.optional(),open:z.boolean().optional()}).strict(),
 z.object({type:z.literal('code'),...identity,code:writing.optional(),language:z.string().max(64).regex(/^[\w.+#-]*$/).nullable().optional(),theme:z.string().max(64).optional()}).strict(),
 z.object({type:z.literal('divider'),...identity,style:z.enum(['thinLine','thickLine','dottedCircles','fourCircles','washiTape']).optional(),color:color.nullable().optional(),imageID:identifier.nullable().optional(),tapeSize:z.enum(['thin','thick']).nullable().optional(),photo:photo.nullable().optional()}).strict(),
 z.object({type:z.literal('lineBreak'),...identity}).strict(),
 z.object({type:z.literal('existingBlock'),id:identifier,kind:z.literal('button')}).strict(),
 z.object({type:z.literal('pageBreak'),...identity}).strict(),
 z.object({type:z.literal('page'),...identity,documentID:identifier.optional()}).strict(),
 z.object({type:z.literal('collection'),...identity,collectionID:identifier.optional(),documentID:identifier.optional()}).strict(),
 z.object({type:z.literal('tableCell'),...cellFields}).strict(),
 z.object({type:z.literal('tableRow'),...identity,cells:z.array(cell).min(1).max(200)}).strict(),
 z.object({type:z.literal('table'),...identity,name:z.string().max(4096).optional(),headerRow:z.boolean().optional(),leftOffset:z.number().finite().optional(),stripeColor:color.nullable().optional(),columnless:z.boolean().optional(),rowless:z.boolean().optional(),rows:z.array(z.array(cell).min(1).max(200)).min(1).max(200).optional()}).strict(),
 ...customBlockSchemas(identity,textFields,children)
]));

export function assertPublicContentBudget(value:unknown){
 const pending:{value:unknown;depth:number}[]=[{value,depth:0}];let count=0,characters=0;
 while(pending.length){
  const {value,depth}=pending.pop()!;
  if(depth>64||++count>100000)throw new PublicContentError('content_limit_exceeded','Use fewer blocks or less deeply nested content.');
  if(typeof value==='string'){characters+=value.length;if(characters>1_000_000)throw new PublicContentError('content_limit_exceeded','Content must not exceed one million characters.');}
  else if(value&&typeof value==='object')for(const child of Object.values(value))pending.push({value:child,depth:depth+1});
 }
}
function parseBlock(value:unknown):PublicBlock{
 if(value&&typeof value==='object'&&(value as any).type==='numberedList'&&Object.hasOwn(value,'markerStyle')){
  const {markerStyle,...rest}=value as any;value={...rest,numberFormat:rest.numberFormat??markerStyle};
 }
 const result=publicBlockSchema.safeParse(value);
 if(!result.success){const issue=result.error.issues[0],path=['content',...issue.path.map(String)].join('.');invalid('Check the block type, required fields and supported values for this field.',path);}
 const inspect=(block:any)=>{
  if(own(block,'text')&&own(block,'richText'))invalid('Choose either text or richText, not both.');
  if(block.richText?.some((run:PublicTextRun)=>run.linkTitle&&!run.link))invalid('A link title requires a link.');
  if((own(block,'text')||own(block,'richText'))&&own(block,'children')&&block.type&&!['toggle','listItem','checklistItem'].includes(block.type))invalid('Choose writing or child blocks, not both.');
  for(const [plain,rich]of [['title','richTitle'],['description','richDescription'],['label','richLabel'],['value','richValue']])if(own(block,plain)&&own(block,rich))invalid('Choose plain writing or formatted writing for this value, not both.');
  for(const run of block.richText??[])if(run.tag&&Object.keys(run).some(key=>key!=='tag'&&!(key==='text'&&run.text==='')))invalid('A tag segment cannot also contain writing or text styling.');
  if(block.leadingBlock){if(block.type!=='toggle'&&!['paragraph','heading','caption'].includes(block.leadingBlock.type))invalid('A list item begins with a paragraph, heading or caption.');if(own(block,'text')||own(block,'richText'))invalid('Choose leadingBlock or writing for this item.');inspect(block.leadingBlock);}
  for(const child of block.children??[])inspect(child);
  for(const item of block.items??[])if(typeof item==='object')inspect({...item,type:block.type==='checklist'?'checklistItem':'listItem'});
  for(const item of block.cells??[])if(typeof item==='object')inspect({...item,type:'tableCell'});
  if(['bulletedList','numberedList'].includes(block.type)&&block.items?.some((item:any)=>typeof item==='object'&&['checked','crossed','taskID','appearance'].some(key=>own(item,key))))invalid('Completion and task settings are only available for checklist items.');
  if(block.type==='listItem'&&['checked','crossed','taskID','appearance'].some(key=>own(block,key)))invalid('Completion and task settings are only available for checklist items.');
  if(block.type==='checklistItem'&&block.leadingBlock?.type!=='paragraph'&&block.leadingBlock)invalid('A checklist item begins with a paragraph.');
  for(const row of block.rows??[])if(Array.isArray(row)){for(const item of row)if(typeof item==='object')inspect({...item,type:'tableCell'});}else inspect({...row,type:'listGridRow'});
  for(const tab of block.tabs??[])inspect({...tab,type:'tab'});
  for(const day of block.days??[])inspect({...day,type:'calendarDay'});
  for(const record of block.records??[])inspect({...record,type:'record'});
  for(const field of block.fields??[])inspect({...field,type:'recordField'});
 };
 inspect(result.data);return result.data;
}
const plain=(text:string):NodeJSON=>({type:'paragraph',content:inlineNodes([{text}])});
function inlineNodes(runs:PublicTextRun[]):NodeJSON[]{
 return runs.flatMap<NodeJSON>(run=>{
  if(run.tag)return [{type:'inlineTag',attrs:{name:run.tag.replace(/^#/, '')}}];
  const marks:any[]=[];
  for(const type of ['bold','italic','underline','strike','code'] as const)if(run[type])marks.push({type});
  if(run.link)marks.push({type:'link',attrs:{href:run.link,...(run.linkTitle?{title:run.linkTitle}:{})}});
  if(run.color&&run.gradient)invalid('Choose a solid text color or a gradient, not both.');
  if(run.color||run.gradient)marks.push({type:'textStyle',attrs:{...(run.color?{color:run.color}:{}),...(run.gradient?{gradient:{...run.gradient,angle:((Math.round(run.gradient.angle)%360)+360)%360}}:{})}});
  const attrs=Object.fromEntries(['highlight','fontFamily','fontSize','verticalAlign'].filter(key=>own(run,key)).map(key=>[key,(run as any)[key]]));
  if(Object.keys(attrs).length)marks.push({type:'inlineFormat',attrs});
  return run.text.split(/\r\n|\r|\n/).flatMap<NodeJSON>((text,index)=>[...(index?[{type:'hardBreak'}]:[]),...(text?[{type:'text',text,...(marks.length?{marks}:{})}]:[])]);
 });
}
function inline(block:any){return inlineNodes(block.richText??[{text:block.text??''}]);}
const attrMap:Record<string,string>={alignment:'textAlign',indent:'indent',font:'blockFont'};
function mappedAttrs(block:PublicBlock,mapping:Record<string,string>={}){
 const result:Record<string,unknown>={};
 if(block.id)result.id=block.id;
 if(own(block,'textAlignment'))result.textAlign=block.textAlignment;
 if(own(block,'indent'))result.indent=block.indent;
 const placeholder=block.templatePlaceholder as any;if(placeholder){if(own(placeholder,'enabled'))result.placeholderEnabled=placeholder.enabled;if(own(placeholder,'guidance'))result.placeholderGuidance=placeholder.guidance;}
 for(const [field,attribute]of Object.entries(mapping))if(own(block,field))result[attribute]=block[field];
 return result;
}
function cellNode(value:any,header:boolean,decode:(b:PublicBlock)=>NodeJSON=b=>encodeBlock(b)):NodeJSON{
 const c=typeof value==='string'?{text:value}:value;
 const content=c.children?.map(decode)??[{type:'paragraph',content:inline(c)}];
 return {type:(c.header??header)?'tableHeader':'tableCell',attrs:mappedAttrs(c,{columnSpan:'colspan',rowSpan:'rowspan',columnWidths:'colwidth',backgroundColor:'fillColor',textColor:'textColor',alignment:'align',font:'font',bold:'bold',italic:'italic',strike:'strike',code:'code',formula:'formula',format:'format',decimals:'decimals',currency:'currency'}),content:content.length?content:[plain('')]};
}
const cellType=(type:string)=>type==='tableCell'||type==='tableHeader';
function tableColumns(rows:any[][]){
 const occupied:number[]=[];let expected:number|undefined;
 for(const [index,row]of rows.entries()){
  let column=0;
  for(const value of row){
   const cell=typeof value==='string'?{}:value,width=cell.columnSpan??1,height=cell.rowSpan??1;
   while((occupied[column]??0)>index)column++;
   if(column+width>200||index+height>rows.length)invalid('Keep merged table cells inside the table boundaries.');
   for(let offset=0;offset<width;offset++){if((occupied[column+offset]??0)>index)invalid('Merged table cells must not overlap.');occupied[column+offset]=index+height;}
   if(cell.columnWidths&&cell.columnWidths.length!==width)invalid('Provide one column width for each column spanned by the cell.');
   column+=width;
  }
  const width=Math.max(column,...occupied.map((until,columnIndex)=>until>index?columnIndex+1:0));
  if(Array.from({length:width},(_,columnIndex)=>(occupied[columnIndex]??0)>index).some(filled=>!filled))invalid('Table rows must not leave gaps between merged cells.');
  if(expected!==undefined&&width!==expected)invalid('Table rows must cover the same columns, including merged cells.');expected=width;
 }
 return expected??1;
}
function encodeBlock(block:PublicBlock,existing?:NodeJSON,previous=new Map<string,NodeJSON>()):NodeJSON{
 existing??=block.id?previous.get(block.id):undefined;
 if(block.id&&!existing)invalid('Omit id when creating content. Use a Penned-assigned ID only to edit existing content.','id');
 const b=block as any;let node:NodeJSON;
 const decode=(child:PublicBlock)=>encodeBlock(child,undefined,previous);
 const context={decode,encode:encodePublicBlock,inline,writing:writingFields,fail:invalid};
 const nested=()=>b.children.length?b.children.map(decode):[plain('')];
 switch(b.type){
  case 'paragraph':case 'caption':case 'heading':node={type:b.type,attrs:mappedAttrs(b,{...attrMap,level:'level',label:'label'}),content:inline(b)};break;
  case 'bulletedList':case 'numberedList':case 'checklist':
   node={type:b.type==='bulletedList'?'bulletList':b.type==='numberedList'?'orderedList':'taskList',attrs:mappedAttrs(b,{start:'start',numberFormat:'type',appearance:'checklistAppearance'}),content:(b.items??['']).map((value:any)=>{
    const item=typeof value==='string'?{text:value}:value;
    return decode({...item,type:b.type==='checklist'?'checklistItem':'listItem'});
   })};break;
  case 'listItem':case 'checklistItem':node={type:b.type==='listItem'?'listItem':'taskItem',attrs:{...mappedAttrs(b,{checked:'checked',crossed:'crossed',appearance:'checklistAppearance'}),...(b.taskID?{trackedTask:{id:b.taskID}}:{})},content:[b.leadingBlock?decode(b.leadingBlock):{type:'paragraph',content:inline(b)},...(b.children??[]).map(decode)]};break;
  case 'quote':case 'callout':case 'iconCallout':case 'gridCard':{
   const fields=['title','icon','iconColor','backgroundColor','titleColor','textColor','collapsible','collapsed','collapseColor','width','height','widthPercent','minimumHeight','imageTint'];
   const mapping=Object.fromEntries(fields.map(field=>[field,field]));
   if(b.type==='quote')mapping.color='color';
   if(b.type==='callout')mapping.backgroundColor='color';
   Object.assign(mapping,b.type==='gridCard'?{alignment:'alignment'}:attrMap);
   node={type:b.type==='quote'?'blockquote':b.type==='callout'?'plainCallout':b.type,attrs:mappedAttrs(b,mapping),content:b.children?nested():[{type:'paragraph',content:inline(b)}]};
   if(b.type==='callout'&&own(b,'source'))node.attrs!.clipSource=b.source?{url:b.source.url,title:b.source.title??b.source.url,...(b.source.attachmentID?{file:{attachmentID:b.source.attachmentID}}:{})}:null;
   break;
  }
  case 'toggle':node={type:'toggleItem',attrs:mappedAttrs(b,{open:'open'}),content:[b.leadingBlock?decode(b.leadingBlock):{type:'paragraph',content:inline(b)},...(b.children??[]).map(decode)]};break;
  case 'code':node={type:'codeBlock',attrs:mappedAttrs(b,{language:'language',theme:'theme'}),content:b.code?[{type:'text',text:b.code}]:[]};break;
  case 'divider':node={type:'divider',attrs:mappedAttrs(b,{style:'style',color:'color',imageID:'imagePath',tapeSize:'tapeSize',photo:'remotePhoto'})};break;
  case 'lineBreak':node={type:'hardBreak',attrs:mappedAttrs(b)};break;
  case 'existingBlock':if(!existing||existing.type!=='automationButton')return invalid('This reference can only retain an existing button in the same document.');return structuredClone(existing);
  case 'pageBreak':node={type:'pageBreak',attrs:mappedAttrs(b)};break;
  case 'page':if(!b.documentID&&!existing?.attrs?.documentID)return invalid('Choose an existing nested document.','documentID');node={type:'pageReference',attrs:mappedAttrs(b,{documentID:'documentID'})};break;
  case 'collection':if(!b.collectionID&&!existing?.attrs?.collectionID)return invalid('Choose an existing collection.','collectionID');node={type:'collection',attrs:mappedAttrs(b,{collectionID:'collectionID',documentID:'documentID'})};break;
  case 'tableCell':node=cellNode(b,existing?.type==='tableHeader',decode);break;
  case 'tableRow':node={type:'tableRow',attrs:mappedAttrs(b),content:b.cells.map((value:any)=>cellNode(value,false,decode))};break;
  case 'table':{
   if(!b.rows&&existing){node={type:'table',attrs:mappedAttrs(b,{name:'name',headerRow:'headerRow',leftOffset:'leftOffset',stripeColor:'stripeColor',columnless:'columnless',rowless:'rowless'}),content:structuredClone(existing.content??[])};if(own(b,'headerRow')&&node.content?.[0])node.content[0].content=node.content[0].content?.map(cell=>({...cell,type:b.headerRow?'tableHeader':'tableCell'}));break;}
   const rows=b.rows??[['']],columns=tableColumns(rows);
   const header=b.headerRow??existing?.attrs?.headerRow??true;
   node={type:'table',attrs:{...mappedAttrs(b,{name:'name',headerRow:'headerRow',leftOffset:'leftOffset',stripeColor:'stripeColor',columnless:'columnless',rowless:'rowless'}),rowCount:rows.length,columnCount:columns,headerRow:header},content:rows.map((row:any[],rowIndex:number)=>({type:'tableRow',content:row.map(value=>cellNode(value,header&&rowIndex===0,decode))}))};break;
  }
  default:{const custom=decodeCustomBlock(b,context,existing);if(!custom)return invalid('Choose a supported Penned block type.');node=custom;node.attrs={...node.attrs,...mappedAttrs(b)};break;}
 }
 if(!existing)return node;
 if(node.type!==existing.type&&!(cellType(node.type)&&cellType(existing.type)))invalid('An update must keep the existing block type. Insert a different block explicitly instead.','block.type');
 if(node.type==='templateComponent'&&(existing.attrs?.definition as any)?.kind!==b.type)invalid('An update must keep the selected component type.','block.type');
 if(block.id&&block.id!==existing.attrs?.id)invalid('The supplied block ID does not match the selected block.','block.id');
 node.attrs={...existing.attrs,...node.attrs,id:existing.attrs?.id};
 // A targeted public update changes only supplied writing/children/settings.
 const writingChanged=['text','richText','children','leadingBlock','items','rows','cells','code','tabs','days','records','fields','richTitle','richDescription','richLabel','richValue'].some(key=>own(b,key))||b.type==='table'&&own(b,'headerRow')||(['informationCard','record'].includes(b.type)&&['title','description','label'].some(key=>own(b,key)))||(['listGridRow','recordField'].includes(b.type)&&['label','value'].some(key=>own(b,key)));
 if(node.content&&!writingChanged)node.content=structuredClone(existing.content??[]);
 if(['toggle','listItem','checklistItem'].includes(b.type)){
  const first=b.leadingBlock?node.content![0]:own(b,'text')||own(b,'richText')?{...node.content![0],attrs:structuredClone(existing.content?.[0]?.attrs)}:structuredClone(existing.content?.[0]??plain(''));
  node.content=[first,...(own(b,'children')?node.content!.slice(1):structuredClone(existing.content?.slice(1)??[]))];
 }
 for(const [index,child]of (node.content??[]).entries()){
  const old=existing.content?.[index];if(child.type!=='text'||old?.type!=='text'||old.text!==child.text)continue;
  child.marks=child.marks?.map(raw=>{const mark=raw as {type:string;attrs?:Record<string,unknown>},before=old.marks?.find(value=>(value as any).type===mark.type) as typeof mark|undefined;if(!before||mark.type==='link'&&before.attrs?.href!==mark.attrs?.href)return mark;return {...mark,...(before.attrs||mark.attrs?{attrs:{...before.attrs,...mark.attrs}}:{})};});
 }
 return node;
}

const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'};
function unescape(text:string){
 return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi,(original,name:string)=>{
  if(name[0]==='#'){const number=name[1].toLowerCase()==='x'?parseInt(name.slice(2),16):Number(name.slice(1));return number>0&&number<=0x10ffff&&!(number>=0xd800&&number<=0xdfff)?String.fromCodePoint(number):'\ufffd';}
  if(own(entities,name))return entities[name];
  return unsupported('This named HTML entity is not supported in Markdown. Use the actual character instead.');
 });
}
function markdownInline(tokens:Token[],marks:any[]=[]):NodeJSON[]{
 return tokens.flatMap<NodeJSON>(token=>{
  switch(token.type){
   case 'escape':return [{type:'text',text:(token as Tokens.Escape).text,...(marks.length?{marks}:{})}];
   case 'text':{const t=token as Tokens.Text;return t.tokens?markdownInline(t.tokens,marks):t.text?[{type:'text',text:unescape(t.text),...(marks.length?{marks}:{})}]:[];}
   case 'strong':return markdownInline((token as Tokens.Strong).tokens,[...marks,{type:'bold'}]);
   case 'em':return markdownInline((token as Tokens.Em).tokens,[...marks,{type:'italic'}]);
   case 'del':return markdownInline((token as Tokens.Del).tokens,[...marks,{type:'strike'}]);
   case 'codespan':return [{type:'text',text:(token as Tokens.Codespan).text,marks:[...marks,{type:'code'}]}];
   case 'br':return [{type:'hardBreak'}];
   case 'link':{const link=token as Tokens.Link,href=unescape(link.href);if(!safeLink.safeParse(href).success)invalid('Use an http, https, mailto or tel link.');return markdownInline(link.tokens,[...marks,{type:'link',attrs:{href,...(link.title?{title:unescape(link.title)}:{})}}]);}
   case 'image':return unsupported('Upload images through the attachment API. Markdown image imports are not yet supported.');
   case 'html':return unsupported('Raw HTML is not supported in Markdown content. Use a public Penned block for custom content.');
   default:return unsupported('This Markdown feature is not yet supported.');
  }
 });
}
function markdownBlocks(tokens:Token[]):NodeJSON[]{
 return tokens.flatMap<NodeJSON>(token=>{
  switch(token.type){
   case 'space':case 'def':return [];
   case 'paragraph':case 'text':return [{type:'paragraph',content:markdownInline((token as Tokens.Paragraph).tokens??[{type:'text',raw:(token as Tokens.Text).text,text:(token as Tokens.Text).text}])}];
   case 'heading':{const heading=token as Tokens.Heading;return [{type:'heading',attrs:{level:heading.depth},content:markdownInline(heading.tokens)}];}
   case 'hr':return [{type:'divider',attrs:{style:'thinLine'}}];
   case 'blockquote':return [{type:'blockquote',content:markdownBlocks((token as Tokens.Blockquote).tokens)}];
   case 'code':{const code=token as Tokens.Code,language=code.lang?.trim().split(/\s+/)[0]??null;if(language?.toLowerCase()==='mermaid')return [{type:'mermaidDiagram',attrs:{source:code.text}}];return [{type:'codeBlock',attrs:{language},content:code.text?[{type:'text',text:code.text}]:[]}];}
   case 'list':{
    const list=token as Tokens.List;
    if(list.items.some(item=>item.task)&&!list.items.every(item=>item.task))return unsupported('Use separate Markdown lists for checklist items and ordinary list items.');
    const tasks=list.items.every(item=>item.task);
    return [{type:tasks?'taskList':list.ordered?'orderedList':'bulletList',...(list.ordered?{attrs:{start:Number(list.start)||1}}:{}),content:list.items.map(item=>{
     const content=markdownBlocks(item.tokens);if(!content.length||content[0].type!=='paragraph')content.unshift(plain(''));
     return {type:tasks?'taskItem':'listItem',...(tasks?{attrs:{checked:item.checked??false}}:{}),content};
    })}];
   }
   case 'table':{
    const table=token as Tokens.Table;
    return [{type:'table',attrs:{name:'Table',headerRow:true,rowCount:table.rows.length+1,columnCount:table.header.length},content:[table.header,...table.rows].map((row,index)=>({type:'tableRow',content:row.map((cell,column)=>({type:index===0?'tableHeader':'tableCell',attrs:{align:table.align[column]??'left'},content:[{type:'paragraph',content:markdownInline(cell.tokens)}]}))}))}];
   }
   case 'html':return unsupported('Raw HTML is not supported in Markdown content. Use a public Penned block for custom content.');
   default:return unsupported('This Markdown feature is not yet supported.');
  }
 });
}
function preserveIdentities(root:NodeJSON,previous:NodeJSON){
 const saved=new Map<string,NodeJSON>();
 const visit=(node:NodeJSON)=>{if(typeof node.attrs?.id==='string')saved.set(node.attrs.id,node);for(const child of node.content??[])visit(child);};visit(previous);
 const merge=(node:NodeJSON,fallback?:NodeJSON):NodeJSON=>{
  const old=typeof node.attrs?.id==='string'?saved.get(node.attrs.id):fallback;
  if(old&&old.type!==node.type&&!(cellType(old.type)&&cellType(node.type)))invalid('An existing block ID cannot be reused for a different block type.');
  const attrs=old?{...old.attrs,...node.attrs}:node.attrs;
  if(old&&node.type==='heading'&&attrs?.label&&old.attrs?.label)attrs.label={...old.attrs.label as object,...attrs.label as object};
  if(old&&attrs?.checklistAppearance&&old.attrs?.checklistAppearance)attrs.checklistAppearance={...old.attrs.checklistAppearance as object,...attrs.checklistAppearance as object};
  if(old&&['tableCell','tableHeader'].includes(node.type)&&node.attrs&&own(node.attrs,'formula')&&node.attrs.formula!==old.attrs?.formula)attrs!.calculated=null;
  const wrappers=['listItem','taskItem','toggleItem','table','tableRow','informationCard','informationCardBody','minimalRecord','minimalField','listGridRow','listGridLabel','listGridValue'].includes(node.type);
  return {...node,...(attrs?{attrs}:{}),...(node.content?{content:node.content.map((child,index)=>{const candidate=old?.content?.[index];return merge(child,wrappers&&candidate?.type===child.type?candidate:undefined);})}:{})};
 };
 return merge(root,previous);
}
export function decodePublicContent(format:ContentFormat,content:unknown,existing?:NodeJSON):NodeJSON{
 assertPublicContentBudget(content);let blocks:NodeJSON[];
 if(format==='blocks'){
  if(!Array.isArray(content))invalid('For blocks format, provide a list of Penned blocks.');
  const previous=new Map<string,NodeJSON>();if(existing){const visit=(node:NodeJSON)=>{if(typeof node.attrs?.id==='string')previous.set(node.attrs.id,node);for(const child of node.content??[])visit(child);};visit(existing);}
  blocks=content.map(value=>encodeBlock(parseBlock(value),undefined,previous));
 }else{
  if(typeof content!=='string')invalid('For text or Markdown format, provide text.');
  if(format==='text'){const lines=content.split(/\r\n|\r|\n/);if(lines.length>10000)throw new PublicContentError('content_limit_exceeded','Send no more than ten thousand paragraphs in one request.');blocks=lines.map(plain);}
  else if(format==='markdown'){
   let tokens:Token[];try{tokens=lexer(content,{gfm:true});assertPublicContentBudget(tokens);}catch(error){if(error instanceof PublicContentError)throw error;return invalid('This Markdown could not be parsed. Simplify the nesting or split the content.');}
   blocks=markdownBlocks(tokens);
  }else return invalid('Choose text, markdown or blocks.','format');
 }
 const root:NodeJSON={type:'doc',content:blocks.length?blocks:[plain('')]};
 assertPublicContentBudget(root);
 return existing?preserveInAppContent(preserveIdentities(root,existing),existing):root;
}
export function decodePublicBlock(value:unknown,existing?:NodeJSON){
 assertPublicContentBudget(value);const previous=new Map<string,NodeJSON>();if(existing){const visit=(n:NodeJSON)=>{if(typeof n.attrs?.id==='string')previous.set(n.attrs.id,n);for(const child of n.content??[])visit(child);};visit(existing);}
 const node=encodeBlock(parseBlock(value),existing,previous);
 return existing?preserveInAppContent(preserveIdentities(node,existing),existing):node;
}

function textRuns(nodes:NodeJSON[]):PublicTextRun[]{
 return nodes.map(node=>{
  if(node.type==='hardBreak')return {text:'\n'};
  if(node.type==='inlineTag')return {text:'',tag:String(node.attrs?.name??'')};
  if(node.type!=='text')return unsupported('This inline content does not yet have a public block mapping.');
  const run:PublicTextRun={text:node.text??''};
  for(const raw of node.marks??[]){const mark=raw as {type:string;attrs?:Record<string,any>},a=mark.attrs??{};
   const handled=mark.type==='link'?['href','title','pennedPreview']:mark.type==='textStyle'?['color','gradient']:mark.type==='inlineFormat'?['highlight','fontFamily','fontSize','verticalAlign']:[];
   for(const [field,value]of Object.entries(a))if(!handled.includes(field)&&JSON.stringify(value)!==JSON.stringify(registered.marks[mark.type]?.attrs[field]?.default))return unsupported('This text styling needs additional public-format support. Use a targeted update to preserve it.');
   if(['bold','italic','underline','strike','code'].includes(mark.type))(run as any)[mark.type]=true;
   else if(mark.type==='link'){
    if(!safeLink.safeParse(a.href).success)return unsupported('This link cannot be returned as a safe public web, mail or phone link.');
    run.link=a.href;if(a.title)run.linkTitle=a.title;
   }else if(mark.type==='textStyle'){
    if(a.gradient)run.gradient=a.gradient;else if(a.color)run.color=a.color;
   }else if(mark.type==='inlineFormat')for(const field of ['highlight','fontFamily','fontSize','verticalAlign']){if(a[field]!=null)(run as any)[field]=a[field];}
   else return unsupported('This formatting needs additional public-format support.');
  }
  return run;
 });
}
function writingFields(nodes:NodeJSON[]){const runs=textRuns(nodes);return runs.every(run=>Object.keys(run).length===1)?{text:runs.map(run=>run.text).join('')}:{richText:runs};}
function requireMappedAttributes(node:NodeJSON,handled:string[]){
 const defaults=registered.nodes[node.type]?.attrs??{};
 for(const [name,value]of Object.entries(node.attrs??{})){
  if(['id','textAlign','indent','placeholderEnabled','placeholderGuidance','placeholderProjection'].includes(name)||handled.includes(name)||JSON.stringify(value)===JSON.stringify(defaults[name]?.default))continue;
  return unsupported('This block has settings that are not yet represented by the requested public format. Use a targeted update to preserve them.');
 }
}
function encodePublicBlock(node:NodeJSON):PublicBlock{
 if(node.type==='automationButton')return {type:'existingBlock',id:String(node.attrs?.id??''),kind:'button'};
 const a=node.attrs??{},id=typeof a.id==='string'?{id:a.id}:{},result:any={...id};
 const fields:Record<string,string[]>={paragraph:['textAlign','indent','blockFont'],caption:['textAlign','indent','blockFont'],heading:['textAlign','indent','blockFont','level'],bulletList:[],orderedList:['start'],taskList:[],listItem:[],taskItem:['checked'],blockquote:['textAlign','indent','color'],plainCallout:['textAlign','indent','color','textColor'],iconCallout:['textAlign','indent','title','icon','iconColor','backgroundColor','titleColor','textColor','collapsible','collapsed','collapseColor'],gridCard:['title','icon','iconColor','backgroundColor','titleColor','textColor','alignment','width','height'],toggleItem:['open'],codeBlock:['language'],divider:['style','color'],pageBreak:[],pageReference:['documentID'],collection:['collectionID'],table:['name','headerRow','rowCount','columnCount'],tableRow:[],tableCell:['colspan','rowspan','fillColor','textColor','align'],tableHeader:['colspan','rowspan','fillColor','textColor','align']};
 const extra:Record<string,string[]>={heading:['label'],orderedList:['type'],taskList:['checklistAppearance'],taskItem:['checked','crossed','checklistAppearance','trackedTask'],plainCallout:['widthPercent','minimumHeight','clipSource'],iconCallout:['imagePath','imageTint'],codeBlock:['theme'],divider:['imagePath','tapeSize','remotePhoto'],collection:['documentID'],table:['leftOffset','stripeColor','columnless','rowless'],tableCell:['colwidth','formula','calculated','font','bold','italic','strike','code','format','decimals','currency'],tableHeader:['colwidth','formula','calculated','font','bold','italic','strike','code','format','decimals','currency']};
 requireMappedAttributes(node,[...(fields[node.type]??customHandledAttributes(node.type)??[]),...(extra[node.type]??[])]);
 if(a.textAlign!=null)result.textAlignment=a.textAlign;if(a.indent)result.indent=a.indent;
 if(a.placeholderEnabled||a.placeholderGuidance)result.templatePlaceholder={enabled:a.placeholderEnabled??false,...(a.placeholderGuidance?{guidance:a.placeholderGuidance}:{})};
 const copy=(mapping:Record<string,string>)=>{for(const [field,attr]of Object.entries(mapping))if(a[attr]!=null)result[field]=a[attr];};
 switch(node.type){
  case 'paragraph':case 'caption':case 'heading':result.type=node.type;Object.assign(result,writingFields(node.content??[]));copy({...attrMap,level:'level',label:'label'});if(node.type==='heading'&&result.label&&['plaque','banner'].includes(result.label.style))result.label={...result.label,shape:result.label.style,style:'filled'};break;
  case 'bulletList':case 'orderedList':case 'taskList':
   result.type=node.type==='bulletList'?'bulletedList':node.type==='orderedList'?'numberedList':'checklist';if(node.type==='orderedList'){result.start=a.start??1;if(a.type)result.numberFormat=a.type;}
   if(a.checklistAppearance)result.appearance=a.checklistAppearance;
   result.items=(node.content??[]).map(item=>{const {type,...value}=encodePublicBlock(item);return value;});break;
  case 'listItem':case 'taskItem':{
   if(!node.content?.[0])return unsupported('This list item needs a first line.');
   result.type=node.type==='taskItem'?'checklistItem':'listItem';result.leadingBlock=encodePublicBlock(node.content[0]);
   if(node.type==='taskItem'){result.checked=a.checked??false;if(a.crossed)result.crossed=true;if(a.checklistAppearance)result.appearance=a.checklistAppearance;const task=a.trackedTask as any;if(task?.id)result.taskID=task.id;}
   result.children=node.content.slice(1).map(encodePublicBlock);break;
  }
  case 'blockquote':case 'plainCallout':case 'iconCallout':case 'gridCard':
   result.type=node.type==='blockquote'?'quote':node.type==='plainCallout'?'callout':node.type;
   result.children=(node.content??[]).map(encodePublicBlock);
   copy(node.type==='gridCard'?{alignment:'alignment'}:attrMap);
   copy(Object.fromEntries(['title','backgroundColor','titleColor','textColor','collapsible','collapsed','collapseColor','width','height'].map(field=>[field,field])));
   if(node.type==='blockquote')copy({color:'color'});if(node.type==='plainCallout')copy({backgroundColor:'color'});break;
  case 'toggleItem':
   result.type='toggle';result.open=a.open??true;if(node.content?.[0])result.leadingBlock=encodePublicBlock(node.content[0]);result.children=(node.content??[]).slice(1).map(encodePublicBlock);break;
  case 'codeBlock':result.type='code';result.code=(node.content??[]).map(child=>child.text??'').join('');copy({language:'language',theme:'theme'});break;
  case 'divider':
   result.type='divider';copy({style:'style',color:'color',imageID:'imagePath',tapeSize:'tapeSize',photo:'remotePhoto'});break;
  case 'hardBreak':result.type='lineBreak';break;
  case 'pageBreak':result.type='pageBreak';break;
  case 'pageReference':result.type='page';copy({documentID:'documentID'});break;
  case 'collection':result.type='collection';copy({collectionID:'collectionID',documentID:'documentID'});break;
  case 'tableCell':case 'tableHeader':result.type='tableCell';result.header=node.type==='tableHeader';copy({columnSpan:'colspan',rowSpan:'rowspan',columnWidths:'colwidth',backgroundColor:'fillColor',textColor:'textColor',alignment:'align',formula:'formula',result:'calculated',font:'font',bold:'bold',italic:'italic',strike:'strike',code:'code',format:'format',decimals:'decimals',currency:'currency'});result.children=(node.content??[]).map(encodePublicBlock);break;
  case 'tableRow':result.type='tableRow';result.cells=(node.content??[]).map(cell=>{const {type,...fields}=encodePublicBlock(cell);return fields;});break;
  case 'table':
   result.type='table';result.name=a.name??'Table';result.headerRow=a.headerRow??true;copy({leftOffset:'leftOffset',stripeColor:'stripeColor',columnless:'columnless',rowless:'rowless'});
   result.rows=(node.content??[]).map(row=>{requireMappedAttributes(row,[]);return (row.content??[]).map(cell=>{const {type,...value}=encodePublicBlock(cell);return value;});});break;
  default:{const custom=encodeCustomBlock(node,{decode:b=>encodeBlock(b),encode:encodePublicBlock,inline,writing:writingFields,fail:unsupported});if(!custom)return unsupported('This content belongs to a capability unavailable through the public content API.');Object.assign(result,custom);break;}
 }
 if(node.type==='plainCallout'){copy({widthPercent:'widthPercent',minimumHeight:'minimumHeight'});const source=a.clipSource as any;if(source)result.source={url:source.url,title:source.title,...(source.file?.attachmentID?{attachmentID:source.file.attachmentID}:{})};}
 if(!publicBlockSchema.safeParse(result).success)return unsupported('This block uses values outside the currently supported public format. Use a targeted update to preserve them.');
 return result;
}
const escapeMarkdown=(text:string)=>text.replace(/&/g,'&amp;').replace(/([\\`*_[\]{}<>#!|~.+\-=])/g,'\\$1');
function renderInline(nodes:NodeJSON[]):string{
 return nodes.map(node=>{
  if(node.type==='hardBreak')return '  \n';
  if(node.type==='inlineTag')return escapeMarkdown('#'+String(node.attrs?.name??''));
  if(node.type!=='text')return unsupported('This inline content cannot yet be represented in Markdown.');
  const marks=((node.marks??[]) as {type:string;attrs?:Record<string,any>}[]).filter(mark=>['code','bold','italic','strike','link'].includes(mark.type));
  const order=['code','bold','italic','strike','link'];
  if(marks.some(mark=>!order.includes(mark.type)))return unsupported('This text formatting cannot be preserved in Markdown. Request text or Penned blocks instead.');
  if(marks.some(mark=>['bold','italic','strike'].includes(mark.type))&&/^\s|\s$/.test(node.text??''))return escapeMarkdown(node.text??'');
  let text=escapeMarkdown(node.text??'');
  for(const mark of [...marks].sort((a,b)=>order.indexOf(a.type)-order.indexOf(b.type))){
   if(mark.type==='code'){const value=node.text??'',fence='`'.repeat(Math.max(0,...Array.from(value.matchAll(/`+/g),m=>m[0].length))+1),padding=/^`|`$/.test(value)||/^ | $/.test(value)&&!/^[ ]+$/.test(value)?' ':'';text=fence+padding+value+padding+fence;}
   else if(mark.type==='bold')text='**'+text+'**';else if(mark.type==='italic')text='*'+text+'*';else if(mark.type==='strike')text='~~'+text+'~~';
   else if(mark.type==='link'){const href=mark.attrs?.href;if(!safeLink.safeParse(href).success)return unsupported('This link cannot yet be represented in Markdown.');const title=mark.attrs?.title?' "'+String(mark.attrs.title).replace(/[\\"]/g,'\\$&')+'"':'';text='['+text+']('+href.replace(/[()\s]/g,(c:string)=>encodeURIComponent(c))+title+')';}
   else return unsupported('This text formatting cannot be preserved in Markdown. Request text or Penned blocks instead.');
  }
  return text;
 }).join('');
}
function renderMarkdown(nodes:NodeJSON[]):string{
 return nodes.map(node=>{
  switch(node.type){
   case 'text':return renderInline([node]);
   case 'hardBreak':return '\n';
   case 'paragraph':case 'caption':return renderInline(node.content??[]);
   case 'heading':return '#'.repeat(Number(node.attrs?.level)||1)+' '+renderInline(node.content??[]);
   case 'blockquote':return renderMarkdown(node.content??[]).split('\n').map(line=>'> '+line).join('\n');
   case 'bulletList':case 'orderedList':case 'taskList':return (node.content??[]).map((item,index)=>{
    const marker=node.type==='orderedList'?String(Number(node.attrs?.start??1)+index)+'. ':node.type==='taskList'?'- ['+(item.attrs?.checked?'x':' ')+'] ':'- ';
    return renderMarkdown(item.content??[]).split('\n').map((line,i)=>(i?' '.repeat(marker.length):marker)+line).join('\n');
   }).join('\n');
   case 'codeBlock':{const text=(node.content??[]).map(n=>n.text??'').join(''),fence='`'.repeat(Math.max(2,...Array.from(text.matchAll(/`+/g),m=>m[0].length))+1);return fence+String(node.attrs?.language??'')+'\n'+text+'\n'+fence;}
   case 'divider':case 'pageBreak':return '---';
   case 'table':{
    const rows=node.content??[];if(!rows.length)return '';
    const columns=rows[0].content??[],alignments=columns.map(cell=>cell.attrs?.align??'left');
    const lines=rows.map(row=>{
     return '| '+(row.content??[]).map((cell,column)=>{
     return escapeMarkdown(cell.attrs?.calculated!=null?String(cell.attrs.calculated):readableText(cell)).replace(/\r?\n/g,' ');
     }).join(' | ')+' |';
    });
    lines.splice(1,0,'| '+alignments.map(value=>value==='center'?':---:':value==='right'?'---:':'---').join(' | ')+' |');return lines.join('\n');
   }
   default:{
    const a:any=node.attrs??{};
    if(['minimalRecordTitle','informationCardTitle'].includes(node.type))return '### '+renderInline(node.content??[]);
    if(['minimalFieldLabel','informationCardLabel'].includes(node.type))return '**'+renderInline(node.content??[])+'**';
    if(node.type==='informationCardDescription')return renderInline(node.content??[]);
    if(node.type==='richLink')return '['+escapeMarkdown(String(a.metadata?.title||readableText(node)||a.href))+']('+String(a.href??'')+')';
    if(node.type==='mermaidDiagram'){const source=String(a.source??''),fence='`'.repeat(Math.max(2,...Array.from(source.matchAll(/`+/g),m=>m[0].length))+1);return fence+'mermaid\n'+source+'\n'+fence;}
    if(node.type==='attachment')return escapeMarkdown(String(a.file?.name??'Attachment'));
    if(node.type==='countdown')return [a.title,a.targetDate].filter(Boolean).map(escapeMarkdown).join(' - ');
    if(node.type==='calculator')return escapeMarkdown(String(a.state?.calculation||a.state?.result||'0'));
    if(node.type==='moodBar')return ['Miserable','Upset','Low','Neutral','Content','Happy','Ecstatic'][Number(a.value??3)]??'';
    if(node.type==='inlineProperty'||node.type==='templateComponent'||node.type==='linkedCalendarEvent')return escapeMarkdown(readableText(node));
    const label=a.title||a.name||a.date;
    return [...(label?['### '+escapeMarkdown(String(label))]:[]),...(node.content?.length?[renderMarkdown(node.content)]:[])].join('\n\n');
   }
  }
 }).join('\n\n');
}
function readableText(node:NodeJSON):string{
 if(node.type==='text')return node.text??'';if(node.type==='hardBreak')return '\n';
 const inline=['paragraph','heading','caption','codeBlock','minimalRecordTitle','minimalFieldLabel','informationCardTitle','informationCardDescription','informationCardLabel','richLink'].includes(node.type);
 const children=(node.content??[]).map(readableText).join(inline?'':'\n');
 if(node.type==='gridCard'||node.type==='iconCallout')return [node.attrs?.title,children].filter(Boolean).join('\n');
 if(node.type==='attachment')return String((node.attrs?.file as any)?.name??'');
 if(node.type==='inlineTag')return '#'+String(node.attrs?.name??'');
 if(node.type==='mermaidDiagram')return String(node.attrs?.source??'');
 if(node.type==='countdown')return [node.attrs?.title,node.attrs?.targetDate].filter(Boolean).join('\n');
 if(node.type==='calculator')return String((node.attrs?.state as any)?.calculation||(node.attrs?.state as any)?.result||'0');
 if(node.type==='moodBar')return ['Miserable','Upset','Low','Neutral','Content','Happy','Ecstatic'][Number(node.attrs?.value??3)]??'';
 if(node.type==='richLink')return String((node.attrs?.metadata as any)?.title||children||node.attrs?.href||'');
 if(node.type==='inlineProperty'){const p=node.attrs?.property as any;if(!p)return '';const value=p.kind==='checkbox'?p.checked?'Checked':'Unchecked':['select','multiSelect'].includes(p.kind)?(p.options??[]).filter((o:any)=>(p.selectedOptionIDs??[]).includes(o.id)).map((o:any)=>o.name).join(', '):p.value??'';return [p.name,value].filter(v=>v!==''&&v!=null).join(': ');}
 if(node.type==='templateComponent'){const d=node.attrs?.definition as any,r=node.attrs?.response;return [d?.label,Array.isArray(r)?(d?.choices??[]).filter((o:any)=>r.includes(o.id)).map((o:any)=>o.label).join(', '):(d?.choices??[]).find((o:any)=>o.id===r)?.label??r].filter(v=>v!=null&&v!=='').join(': ');}
 if(node.type==='linkedCalendarEvent')return [node.attrs?.title,node.attrs?.start,node.attrs?.end].filter(Boolean).join('\n');
 if(['tabPanel','weekDayPanel'].includes(node.type))return [node.attrs?.name??node.attrs?.date,children].filter(Boolean).join('\n');
 return children;
}
export function encodePublicContent(root:NodeJSON,format:ContentFormat):string|PublicBlock[]{
 root=publicContentView(root);
 if(format==='text')return readableText(root);
 if(format==='blocks')return (root.content??[]).map(encodePublicBlock);
 // Markdown is an explicitly simplified reading format, never a page backup.
 return renderMarkdown(root.content??[]);
}
export const publicBlockTypes=['paragraph','caption','heading','bulletedList','numberedList','checklist','listItem','checklistItem','quote','callout','iconCallout','gridCard','toggle','code','divider','pageBreak','page','collection','table','tableRow','tableCell','lineBreak','existingBlock',...customBlockTypes];
export const publicContentExamples=[{type:'paragraph',text:'A quiet moment worth remembering.'},{type:'heading',level:2,text:'Today'},{type:'checklist',items:['Drink water','Read a chapter']},{type:'iconCallout',title:'Remember',text:'Make time for a break.'},{type:'gridCard',title:'Notes',text:'Ideas for the weekend.'},...customContentExamples];
export function contentTranslationCoverage(){
 const covered=new Set(['doc','text','hardBreak','paragraph','caption','heading','bulletList','orderedList','listItem','taskList','taskItem','blockquote','plainCallout','iconCallout','gridCard','toggleItem','codeBlock','divider','pageBreak','pageReference','collection','table','tableRow','tableCell','tableHeader','automationButton',...customEditorNodeTypes]);
 return {unmapped:Object.keys(registered.nodes).filter(type=>!covered.has(type)&&type!=='linkedCalendarEvent'),excluded:{linkedCalendarEvent:'In-app only; omitted from public reads and protected during writes.'},automation:'Existing button references are retained; no Actions or Shortcuts execution changes.'};
}
