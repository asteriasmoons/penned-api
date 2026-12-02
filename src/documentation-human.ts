import type {Schema} from './documentation-policy.js';
import {propertyDescriptions} from './documentation-content.js';

export type HumanField={name:string;type:string;presence:string;description:string;notes:string;example:string;guide?:string};
export type HumanFieldGroup={title:string;description:string;fields:HumanField[]};
export type ContentSection={id:string;title:string;body:string};
type ProjectionOptions={response?:boolean};
const businessDetails=new Set(['config','recurrence','current','pagination','operation','error','values','edits']);
const contentFields:Record<string,{type:string;description:string;guide:string}>={
 tipTapJSON:{type:'Formatted document',description:'The document body: paragraphs, headings, lists and other supported blocks in their intended order. Start with a working content example and change the text and options you need.',guide:'/docs/guides/editor#a-minimal-paragraph'},
 node:{type:'Content block',description:'One complete block to insert or replace. Choose a supported block example and keep its text, formatting and child content together.',guide:'/docs/guides/editor#choose-the-right-content-write'}
};
const practicalObjects:Record<string,{description?:string;guide:string}>={
 config:{guide:'/docs/guides/task-schedules'},recurrence:{guide:'/docs/guides/task-schedules'},metadataJSON:{description:'The tracked task settings and occurrence information maintained by Penned. Use task operations to change them rather than rewriting task metadata in a document body.',guide:'/docs/guides/task-schedules'},
 configuration:{guide:'/docs/guides/collection-configuration'},configurationJSON:{guide:'/docs/guides/collection-configuration'},valueJSON:{guide:'/docs/guides/collection-configuration'},values:{guide:'/docs/guides/collection-configuration'},
 steps:{guide:'/docs/guides/saved-shortcuts'},settings:{guide:'/docs/guides/saved-shortcuts'},inputs:{guide:'/docs/guides/saved-shortcuts'},outputs:{guide:'/docs/guides/saved-shortcuts'},outputBindings:{guide:'/docs/guides/saved-shortcuts'},parameters:{guide:'/docs/guides/saved-shortcuts'},body:{guide:'/docs/guides/saved-shortcuts'},otherwise:{guide:'/docs/guides/saved-shortcuts'},
 appearanceJSON:{description:'The document appearance saved by Penned. Keep settings you are not deliberately changing; applying an existing saved style is simpler than rebuilding appearance settings.',guide:'/docs/concepts'},cardStyleJSON:{description:'The saved Page or Card presentation. Preserve it when moving or copying existing content.',guide:'/docs/concepts'},file:{guide:'/docs/guides/attachments'},runsJSON:{guide:'/docs/concepts'}
};
function resolve(s:Schema,root:Schema,seen=new Set<string>()):Schema{
 if(!s.$ref)return s;
 if(seen.has(s.$ref))return {type:'object'};
 const target=String(s.$ref).split('/').slice(1).reduce((value:any,key:string)=>value?.[key.replace(/~1/g,'/').replace(/~0/g,'~')],root);
 return target?resolve(target,root,new Set([...seen,s.$ref])):{type:'object'};
}
function alternatives(s:Schema,root:Schema):Schema[]{
 const value=resolve(s,root);
 return (value.anyOf??value.oneOf??[value]).map((v:Schema)=>resolve(v,root)).filter((v:Schema)=>v.type!=='null');
}
function editorShape(s:Schema){return !!(s.properties?.type&&s.properties?.content&&(s.properties?.marks||s.properties?.attrs));}
function typeName(s:Schema,root:Schema):string{
 const variants=alternatives(s,root);
 const types=[...new Set(variants.map(v=>v.type??(v.properties?'object':v.const!==undefined?typeof v.const:v.enum?.length?typeof v.enum[0]:'object')))];
 if(types.length===1&&types[0]==='array'){
  const item=alternatives(variants[0].items??{},root)[0];
  return item?.type==='string'?'List of text values':item?.type==='number'||item?.type==='integer'?'List of numbers':'List';
 }
 return types.map(type=>({string:'Text',integer:'Whole number',number:'Number',boolean:'Yes / no',object:'Object',array:'List'}[String(type)]??'Value')).join(' or ');
}
export function humanConstraints(schema:Schema,root:Schema=schema):string{
 const value=alternatives(schema,root)[0]??{};
 const notes:string[]=[];
 if(value.const!==undefined)notes.push('Use '+JSON.stringify(value.const)+'.');
 if(value.enum?.length)notes.push('Choices: '+value.enum.map((v:unknown)=>JSON.stringify(v)).join(', ')+'.');
 if(value.format)notes.push(({date:'Use YYYY-MM-DD.', 'date-time':'Use an ISO 8601 timestamp.',uri:'Use a URL.',url:'Use a URL.',uuid:'Use a valid resource identity.'} as Record<string,string>)[value.format]??'Format: '+value.format+'.');
 if(value.minLength!==undefined||value.maxLength!==undefined)notes.push(value.minLength!==undefined&&value.maxLength!==undefined?'Length: '+value.minLength+'-'+value.maxLength+' characters.':value.maxLength!==undefined?'Up to '+value.maxLength+' characters.':'At least '+value.minLength+' characters.');
 if(value.minimum!==undefined||value.maximum!==undefined)notes.push(value.minimum!==undefined&&value.maximum!==undefined?'Range: '+value.minimum+'-'+value.maximum+'.':value.minimum!==undefined?'Minimum: '+value.minimum+'.':'Maximum: '+value.maximum+'.');
 if(value.minItems!==undefined||value.maxItems!==undefined)notes.push(value.minItems!==undefined&&value.maxItems!==undefined?'Include '+value.minItems+'-'+value.maxItems+' items.':value.maxItems!==undefined?'Up to '+value.maxItems+' items.':'At least '+value.minItems+' items.');
 if(value.default!==undefined&&typeof value.default!=='object')notes.push('Default: '+JSON.stringify(value.default)+'.');
 if((schema.anyOf??schema.oneOf??[]).some((v:Schema)=>v.type==='null'))notes.push('Null is allowed.');
 return notes.join(' ');
}
function scalarExample(name:string,schema:Schema,root:Schema){
 const s=alternatives(schema,root)[0]??{};
 if(s.default!==undefined&&typeof s.default!=='object')return JSON.stringify(s.default);
 if(s.const!==undefined)return JSON.stringify(s.const);
 if(s.enum?.length)return JSON.stringify(s.enum[0]);
 if(name==='revision'||name==='appendRevision')return '"CURRENT_REVISION"';
 if(/id$/i.test(name))return '"YOUR_'+name.toUpperCase()+'"';
 if(s.format==='date')return '"2026-12-01"';
 if(s.format==='date-time')return '"2026-12-01T09:00:00Z"';
 if(['url','destination'].includes(name))return '"https://example.com/receiver"';
 if(s.type==='boolean')return 'true';
 if(s.type==='integer'||s.type==='number')return String(Math.max(s.minimum??0,1));
 if(s.type==='string')return ['title','name','viewName'].includes(name)?'"Project notes"':'"Your value"';
 return '';
}
function variantTitle(s:Schema,index:number){
 for(const key of ['mode','kind'])if(s.properties?.[key]?.const!==undefined)return 'When '+key+' is '+JSON.stringify(s.properties[key].const);
 if(s.properties?.status)return 'Minimal acknowledgment';
 return index===0?'Resource fields':'Other returned fields';
}

// A presentation-only projection. Never edit the source schema or use this
// bounded view for OpenAPI, validation, execution, or machine contract exports.
export function humanSchemaGroups(schema:Schema|null|undefined,options:ProjectionOptions={}):HumanFieldGroup[]{
 if(!schema)return [];
 const root=schema,groups:HumanFieldGroup[]=[];
 const visit=(input:Schema,title:string,depth:number,context='')=>{
  const choices=alternatives(input,root);
  if(choices.length>1&&choices.every(v=>v.properties)){
   choices.forEach((choice,index)=>visit(choice,title+' / '+variantTitle(choice,index),depth,context));return;
  }
  let object=choices[0]??{};
  if(object.type==='array')object=alternatives(object.items??{},root)[0]??{};
  if(!object.properties)return;
  const fields:HumanField[]=[],children:{name:string;schema:Schema}[]=[];
  for(const [name,raw] of Object.entries(object.properties) as [string,Schema][]){
   const value=alternatives(raw,root)[0]??{};
   const content=contentFields[name]??(editorShape(value)?contentFields.node:undefined);
   const practical=practicalObjects[name];
   const required=(object.required??[]).includes(name);
   const description=content?.description??practical?.description??humanFieldDescription(name,raw);
   fields.push({name,type:content?.type??typeName(raw,root),presence:options.response?(required?'Included':'When applicable'):(required?'Required':'Optional'),description,notes:content?'':humanConstraints(raw,root),example:content?'':scalarExample(name,raw,root),guide:content?.guide??practical?.guide});
   if(!content&&depth<2&&businessDetails.has(name)&&!['metadataJSON','configuration','configurationJSON'].includes(name))children.push({name,schema:raw});
  }
  if(fields.length)groups.push({title,description:context,fields});
  for(const child of children){
   const value=alternatives(child.schema,root)[0]??{};
   visit(child.schema,(value.type==='array'?'Each item in ':'Inside ')+child.name,depth+1,'These fields belong to '+child.name+'. Required markers apply only when you provide this object or choose this request variant.');
  }
 };
 const resolved=resolve(schema,root);
 if(options.response&&resolved.properties?.data){
  const data=resolved.properties.data,items=alternatives(data,root)[0];
  visit(data,items?.type==='array'?'Each returned item':'Returned fields',0,'Successful results are returned under data. Readback permissions can change which result is returned.');
  const envelope={...resolved,properties:Object.fromEntries(Object.entries(resolved.properties).filter(([name])=>name!=='data'))};
  visit(envelope,'Response information',0);
 }else visit(resolved,'Fields to provide',0);
 return groups;
}

const humanDescriptions:Record<string,string>={
 type:'The kind of item being provided or returned. Use the value shown in the relevant working example.',
 content:'The blocks or text inside this item, in their intended order. See the content recipes for a complete example.',
 marks:'Formatting applied to a piece of text, such as bold or a link. See the formatted-text example.',
 attrs:'Options for this block, such as its heading level or callout title. Keep existing options you are not changing.',
 kind:'Choose the kind of field, view or edit you want. The available choices are listed with this field.',
 mode:'Choose one of the supported ways to perform this operation. Each option has its own required fields.'
};
export function humanFieldDescription(name:string,schema:Schema={}){
 const description=schema.description===propertyDescriptions.type&&name!=='type'?undefined:schema.description;
 return humanDescriptions[name]??description??propertyDescriptions[name]??'See the operation guidance for this value.';
}
export const humanOperationOverviews:Record<string,string>={
 post_v1_documents_documentId_blocks:'Insert a supported block into the document or inside an existing container. A top-level append without a parent or index may omit the revision. Inserting at a chosen position or inside a container requires the current document revision, and nested insertion also requires an explicit index.'
};
export const humanRules:Record<string,string>={
 'Node payloads must match the registered editor schema. Preserve stable block IDs; block paths and indices are zero-based.':'Use a supported content example and keep the existing block IDs when updating content. Positions and paths count from zero. Keep child blocks inside a compatible container.'
};
export const humanErrorGuidance:Record<string,string>={
 invalid_request_schema:'Check the request fields and example on this page. Include required values, use the listed types and choices, and omit fields this operation does not accept.',
 invalid_inline_format:'Check the formatted-text example. Apply formatting to the intended text and keep its surrounding paragraph intact.',
 invalid_editor_content:'Check the content recipes. A complete body needs a document wrapper containing supported blocks; keep each block together with its text and options.',
 invalid_editor_mark:'Use a supported text format, such as bold, italic or a link. Check the formatting example and the options for the format you chose.',
 invalid_editor_node:'Use a supported content type from the content guide. Start with its working example rather than inventing a new block type.',
 invalid_editor_structure:'Check the container example. Keep list items inside their list, cells inside their table row, and editable blocks inside a compatible container.',
 unknown_editor_attribute:'This block does not accept one of the supplied options. Start from its working example, or read the existing block and change only the option you need.',
 invalid_slider_range:'The slider maximum must be greater than its minimum. Its step must be positive and no larger than that range. Check the saved slider settings before updating its value.',
 invalid_template_component:'Use a supported template input: rating, slider, singleSelect or multiSelect. Keep its saved choices and range, and provide a value that matches those settings.',
 invalid_component_range:'Use finite numbers for minimum, maximum and step; minimum and maximum must be within -1,000,000,000 to 1,000,000,000.',
 invalid_rating_range:'Use whole-number rating bounds with a maximum greater than the minimum. The difference between them cannot exceed 49.',
 invalid_component_choices:'Provide 1-100 choices, each with a unique nonempty ID and a nonblank label. Keep existing choice IDs when updating an input.'
};

type ContentType={name:string;label:string;description:string};
export const contentTypes:ContentType[]=[
 {name:'paragraph',label:'Paragraph',description:'Write ordinary text, including inline formatting and links.'},
 {name:'heading',label:'Heading',description:'Give a section a heading. Set level for the heading size; level 2 is shown in the example.'},
 {name:'caption',label:'Caption',description:'Add a short caption with text and inline formatting.'},
 {name:'bulletList',label:'Bulleted list',description:'Keep each list item together with its text and any nested blocks.'},
 {name:'orderedList',label:'Numbered list',description:'Create an ordered list; set start when it should begin at another number.'},
 {name:'taskList',label:'Checklist',description:'Create ordinary checkbox items using checked. Use tracked-task endpoints for scheduling and occurrence history.'},
 {name:'blockquote',label:'Quote',description:'Keep one or more text blocks together as a quotation.'},
 {name:'codeBlock',label:'Code',description:'Store literal code as text; language selects its code language. Inline formatting is not used inside this block.'},
 {name:'divider',label:'Divider',description:'Separate sections without creating another text paragraph.'},
 {name:'pageBreak',label:'Page break',description:'Insert a document page boundary without a text body.'},
 {name:'toggleItem',label:'Toggle',description:'Place blocks inside an expandable section. The open setting controls its saved expanded state.'},
 {name:'plainCallout',label:'Callout',description:'Emphasize a group of blocks. Keep its existing color, width and saved content when editing it.'},
 {name:'iconCallout',label:'Icon callout',description:'Add a title, icon and colored background around one or more blocks.'},
 {name:'gridCard',label:'Grid Card',description:'Put editable blocks in a titled card. Its appearance and its actual child content are separate.'},
 {name:'table',label:'Table',description:'Arrange rows and cells containing ordinary blocks. The table example shows a header row and a data row.'},
 {name:'attachment',label:'Image or file',description:'Display an uploaded attachment using the file descriptor returned by the attachment API, not a guessed file path.'},
 {name:'richLink',label:'Link preview',description:'Keep a saved rich-link block and its metadata together when replacing or moving it.'},
 {name:'inlineTag',label:'Inline tag',description:'Insert a tag in text using its name; use the tag APIs to discover existing matches.'},
 {name:'pageReference',label:'Nested Page or Card',description:'Reference a real nested document. Its body remains a separate document, not child text inside this block.'},
 {name:'collection',label:'Collection',description:'Display a collection created by collection operations. Use those operations to manage fields, views and entries.'},
 {name:'inlineProperty',label:'Inline property',description:'Preserve the configured property and its saved value when editing its containing text.'},
 {name:'tabs',label:'Tabs',description:'Keep the tab container and its named panels together; edit a panel using its real block ID.'},
 {name:'weekStrip',label:'Calendar block',description:'Preserve the configured calendar block and day panels; use block reads to locate the editable content you intend to change.'},
 {name:'linkedCalendarEvent',label:'Linked calendar event',description:'Preserve its existing event relationship. A block write does not create a new external calendar API.'},
 {name:'listGrid',label:'List grid',description:'Keep the existing rows, labels, values and presentation together when updating this structured block.'},
 {name:'minimalFields',label:'Record fields',description:'Preserve the record titles and field/value relationships rather than recreating their supporting blocks by guesswork.'},
 {name:'informationCard',label:'Information card',description:'Keep the configured title, description, labels and editable body together.'},
 {name:'moodBar',label:'Mood Bar',description:'Read and preserve the widget settings and current mood value when moving or copying its block.'},
 {name:'countdown',label:'Countdown',description:'Read and preserve the target, visible units, image and appearance settings of the saved widget.'},
 {name:'calculator',label:'Calculator',description:'Keep the saved calculation state and independently configured appearance with the widget.'},
 {name:'mermaidDiagram',label:'Diagram',description:'Store a saved Mermaid diagram source in its supported block rather than using an invented image node.'},
 {name:'templateComponent',label:'Template input',description:'Use rating, slider and choice components only in their supported template/daily-note context. Their values must match the configured choices or range.'},
 {name:'automationButton',label:'Automation button',description:'Preserve its linked shortcut or saved sequence and settings. Button configuration does not grant permission to execute its actions.'}
];
export const supportingContentTypes=new Set(['doc','text','hardBreak','plainCalloutRow','tableRow','tableCell','tableHeader','listItem','taskItem','listGridRow','listGridLabel','listGridValue','tabPanel','weekDayPanel','minimalRecord','minimalRecordTitle','minimalField','minimalFieldLabel','minimalFieldValue','informationCardTitle','informationCardDescription','informationCardLabel','informationCardBody']);
export const formattingGuidance:Record<string,string>={
 bold:'Emphasize text with a bold mark.',italic:'Emphasize text with an italic mark.',underline:'Underline a selected text run.',strike:'Show text with a strike-through.',code:'Mark a short piece of inline code; use a code block for multiple lines.',
 link:'Use href for the target URL. The link example keeps it on the relevant text, not on the whole paragraph.',
 textStyle:'Use color for a text color. Preserve an existing gradient setting when you are not intentionally changing it.',
 inlineFormat:'Optional text settings include highlight, fontFamily, fontSize and verticalAlign. Highlight is a six-digit hex color; font size is 6-96, and verticalAlign accepts sub or super. Change only the settings you need.'
};
const text=(value:string)=>({type:'text',text:value});
const paragraph=(value:string)=>({type:'paragraph',content:[text(value)]});
const doc=(...content:unknown[])=>({type:'doc',content});
const json=(value:unknown)=>'```json\n'+JSON.stringify(value,null,2)+'\n```';
export const contentRecipes=[
 {id:'headings-and-captions',title:'Headings and captions',nodes:['doc','heading','paragraph','caption','text'],marks:[],explanation:'Use a heading for the section title, a paragraph for its body, and a caption for a short secondary note. Set only the heading level you need; ordinary text does not need a list of default editor attributes.',example:doc({type:'heading',attrs:{level:2},content:[text('Project notes')]},paragraph('Decisions from today\'s meeting.'),{type:'caption',content:[text('Prepared for the project team.')]})},
 {id:'text-formatting',title:'Format text and add a link',nodes:['doc','paragraph','text'],marks:['bold','link'],explanation:'Put each differently styled piece of text in its own text run. A mark applies to that run only. This example combines plain text, bold text and a linked phrase.',example:doc({type:'paragraph',content:[text('Please review '),{type:'text',text:'the final draft',marks:[{type:'bold'}]},text(' and '),{type:'text',text:'the project brief',marks:[{type:'link',attrs:{href:'https://example.com/brief'}}]},text('.')]})},
 {id:'lists-and-checklists',title:'Lists and checklists',nodes:['doc','bulletList','orderedList','listItem','taskList','taskItem','paragraph','text'],marks:[],explanation:'A list contains items; each item starts with its own paragraph. Use checked for an ordinary checklist. A tracked task has separate scheduling and occurrence behavior, so use the task API for that instead of manufacturing trackedTask settings.',example:doc({type:'bulletList',content:[{type:'listItem',content:[paragraph('Capture decisions')]},{type:'listItem',content:[paragraph('Share next steps')]}]},{type:'orderedList',attrs:{start:1},content:[{type:'listItem',content:[paragraph('Review the proposal')]}]},{type:'taskList',content:[{type:'taskItem',attrs:{checked:false},content:[paragraph('Send the meeting notes')]}]})},
 {id:'containers',title:'Put content inside a callout, Grid Card or toggle',nodes:['doc','iconCallout','gridCard','toggleItem','paragraph','text'],marks:[],explanation:'Place the actual blocks inside the container. Title and backgroundColor change the callout or card appearance, while content supplies the editable body. A toggle stores its open state and contained blocks. Keep at least one valid child block in these containers.',example:doc({type:'iconCallout',attrs:{title:'Remember',backgroundColor:'#302d36'},content:[paragraph('Bring the latest project notes.')]},{type:'gridCard',attrs:{title:'Next steps'},content:[paragraph('Review the proposal with the team.')]},{type:'toggleItem',attrs:{open:true},content:[paragraph('More details'),paragraph('Supporting notes for the project.')]})},
 {id:'tables',title:'Build a small table',nodes:['doc','table','tableRow','tableHeader','tableCell','paragraph','text'],marks:[],explanation:'A table contains rows; each row contains header or ordinary cells. Put text in a paragraph inside each cell. Keep the row and cell layout together when replacing the table; use returned block IDs to target an existing cell safely.',example:doc({type:'table',attrs:{headerRow:true},content:[{type:'tableRow',content:[{type:'tableHeader',content:[paragraph('Task')]},{type:'tableHeader',content:[paragraph('Owner')]}]},{type:'tableRow',content:[{type:'tableCell',content:[paragraph('Review notes')]},{type:'tableCell',content:[paragraph('Project team')]}]}]})},
 {id:'code-and-separators',title:'Code and section separators',nodes:['doc','codeBlock','divider','pageBreak','text'],marks:[],explanation:'Code blocks contain literal text rather than formatted paragraphs. The language setting describes that code. Dividers and page breaks do not have a text body or child blocks.',example:doc({type:'codeBlock',attrs:{language:'javascript'},content:[text('const message = "Hello from Penned";')]},{type:'divider'},{type:'pageBreak'})}
];
export function contentGuideSections(editor:any):ContentSection[]{
 const nodes=editor?.nodes??{},marks=editor?.marks??{};
 const recipes=contentRecipes.filter(recipe=>recipe.nodes.every(name=>nodes[name])&&recipe.marks.every(name=>marks[name]));
 return [
  {id:'choose-the-right-content-write',title:'Choose the right content write',body:'For a new document body, send tipTapJSON with one doc wrapper containing the blocks in reading order. To insert one block, send that block as node; do not wrap a single-block insertion in another doc. You can omit IDs on new blocks and Penned assigns them.\n\nWhen replacing an existing block, first read it and keep both its type and attrs.id, along with every setting and child block you intend to retain. A full-body replacement replaces the supplied document body, so a targeted block update is usually safer for a small change.'},
  ...recipes.map(recipe=>({id:recipe.id,title:recipe.title,body:recipe.explanation+'\n\n'+json(recipe.example)})),
  {id:'practical-attributes',title:'Change the settings you need',body:'Start with a working example and add only the setting needed for the result. For example, heading uses level, orderedList uses start, taskItem uses checked, toggleItem uses open, and Grid Cards or icon callouts use title and backgroundColor. Inline text formatting belongs on the piece of text being formatted.\n\nFor existing custom blocks, read the current block and preserve settings you are not changing. Do not send temporary preview or placeholder state as document content.'},
  {id:'files-and-nested-pages',title:'Files, nested pages and collections',body:'Upload a file through the [attachment workflow](/docs/guides/attachments), then use its returned file descriptor in an attachment block. Do not invent a storage path or assume an image node exists. In JavaScript, a descriptor you have already read can be used as:\n\n```javascript\nconst file = attachmentResponse.data.file;\nconst node = { type: "attachment", attrs: { file } };\n```\n\nHere attachmentResponse is the authorized attachment metadata response. Send node through the block insertion operation. A pageReference points to a real nested document; keep that document\'s parent relationship valid. A collection block points to a real collection; use the collection API for fields, views and entries. [Document relationships](/docs/guides/documents) and [collection configuration](/docs/guides/collection-configuration) explain the relevant identities.'},
  {id:'custom-blocks-and-widgets',title:'Edit custom blocks without losing their settings',body:'Penned also supports configured tabs, calendars, list grids, record fields, information cards, widgets, diagrams and automation buttons. Read the existing block, identify the text or setting you actually want to change, and send a replacement that keeps the other saved settings and child content. Use supported block move operations when only changing placement.\n\nTemplate input components belong to their permitted template/daily-note context. A regular checklist is not a tracked task, a calendar block does not provide a separate external-calendar API, and an automation button does not grant shortcut execution permission. See [supported content](/docs/data-models/editor) to choose the block that fits your task.'}
 ];
}
