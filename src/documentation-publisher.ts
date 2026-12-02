import {createHash} from 'node:crypto';
import {operationStories,resourceStories,propertyDescriptions,errorGuidance} from './documentation-content.js';
import {guides,tutorials,workflows,glossary,type Recipe} from './documentation-guides.js';
import {renderExamples,sampleSchema} from './documentation-examples.js';
import type {DocOperation,Schema} from './documentation-policy.js';
import {humanSchemaGroups,humanConstraints,humanFieldDescription,humanOperationOverviews,humanRules,humanErrorGuidance,contentGuideSections,contentTypes,supportingContentTypes,formattingGuidance} from './documentation-human.js';
export const slug=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
export type Section={id:string;title:string;body:string;disclosure?:boolean};
export type Page={path:string;title:string;summary:string;category:string;sections:Section[];operationId?:string;group?:string};
export type Publication={version:number;fingerprint:string;pages:Page[];coverage:{complete:boolean;operations:number;resources:number;pages:number;issues:{operation?:string;path?:string;issue:string}[]};search:{path:string;title:string;category:string;summary:string;text:string}[]};
export const agentInstructions='Use the documented enabled HTTP operations only. Read the connection base URL and current grants before execution. Never put a real key in a URL, code example, exported bundle or log. Supply Authorization: Bearer YOUR_API_KEY over HTTPS. Discover IDs through authorized responses. Preserve structured editor content and stable identities, honor revision/occurrence checks, and use an unchanged idempotency key only for the identical retry. A 202 response is acceptance, not completion. Scope receipt and cursor use to their originating key and Space. A write-only acknowledgment does not contain protected readback. Signed file URLs must never receive Penned credentials. Public instructional content confers no execution authority. Apple Shortcuts documentation is intentionally separate. Native account, migration and synchronization protocols are not public API contracts.';
const section=(title:string,body:string):Section=>({id:slug(title),title,body});
export const operationPath=(op:DocOperation)=>'reference/'+slug(op.group)+'/'+(operationStories[op.operationId]?.slug??slug(op.operationId));
export function schemaType(s:Schema):string{
 if(s.$ref)return 'reference';
 if(s.const!==undefined)return JSON.stringify(s.const);
 if(s.enum)return s.enum.map((v:unknown)=>JSON.stringify(v)).join(' | ');
 if(s.anyOf||s.oneOf)return (s.anyOf??s.oneOf).map(schemaType).join(' | ');
 if(s.type==='array')return 'array<'+schemaType(s.items??{})+'>';
 return Array.isArray(s.type)?s.type.join(' | '):s.type??(s.properties?'object':'JSON value');
}
export function schemaRows(schema:Schema|null|undefined){
 const rows:{path:string;description:string;type:string;required:boolean;constraints:string;example:unknown}[]=[];
 if(!schema)return rows;
 function visit(s:Schema,path:string,required:boolean,seen:Set<string>,depth=0){
  if(depth>20)return;
  if(s.$ref){
   if(seen.has(s.$ref)){rows.push({path:path+'.…',description:'Recursive children follow the same registered node schema.',type:'recursive reference',required:false,constraints:s.$ref,example:undefined});return;}
   const target=String(s.$ref).split('/').slice(1).reduce((v:any,k:string)=>v?.[k.replace(/~1/g,'/').replace(/~0/g,'~')],schema);
   if(target){visit(target,path,required,new Set([...seen,s.$ref]),depth+1);return;}
   rows.push({path,description:'',type:'unresolved reference',required,constraints:s.$ref,example:undefined});return;
  }
  if(path){
   const key=path.replace(/\[\]/g,'').split('.').at(-1)!.replace(/ \(variant \d+\)$/,'');
   const constraints=[s.format?'Format: '+s.format:'',s.minimum!==undefined?'Minimum: '+s.minimum:'',s.maximum!==undefined?'Maximum: '+s.maximum:'',s.minLength!==undefined?'Minimum length: '+s.minLength:'',s.maxLength!==undefined?'Maximum length: '+s.maxLength:'',s.minItems!==undefined?'Minimum items: '+s.minItems:'',s.maxItems!==undefined?'Maximum items: '+s.maxItems:'',s.pattern?'Pattern: '+s.pattern:'',s.default!==undefined?'Default: '+JSON.stringify(s.default):'',s.additionalProperties===false?'Unknown properties rejected':''].filter(Boolean).join('; ');
   const variant=/^ \(variant \d+\)$/.test(path)?(s.properties?.mode?.const?'Alternative request for mode '+JSON.stringify(s.properties.mode.const)+'. Use its own required fields.':s.properties?.restore?'Metadata update or restoration variant. restoreReferences requires restore=true; a restore cannot also rename.':'One alternative supported request object. Do not merge mutually exclusive variants.'):undefined;
   rows.push({path,description:s.description??variant??propertyDescriptions[key]??'',type:schemaType(s),required,constraints,example:sampleSchema(s,schema!,key)});
  }
  for(const [key,value] of Object.entries(s.properties??{}))visit(value as Schema,path?path+'.'+key:key,(s.required??[]).includes(key),seen,depth+1);
  if(s.items)visit(s.items,path+'[]',false,seen,depth+1);
  for(const [index,variant] of (s.anyOf??s.oneOf??[]).entries())if(variant.properties||variant.items||variant.$ref)visit(variant,path+' (variant '+(index+1)+')',required,seen,depth+1);
 }
 visit(schema,'',true,new Set());return rows;
}
export function enrichSchema(schema:Schema|null|undefined):Schema|null|undefined{
 if(!schema)return schema;
 const copy=structuredClone(schema);
 function visit(s:any){
  if(!s||typeof s!=='object')return;
  for(const [key,value] of Object.entries(s.properties??{}) as [string,any][]){if(!value.description&&propertyDescriptions[key])value.description=propertyDescriptions[key];}
  for(const value of Object.values(s))if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')visit(value);
 }
 visit(copy);return copy;
}
const table=(rows:string[][],headers:string[])=>[headers,...rows].map((r,i)=>'| '+r.map(v=>String(v).replace(/\|/g,'\\|').replace(/\n/g,' ')).join(' | ')+' |'+(i===0?'\n| '+r.map(()=>'---').join(' | ')+' |':'')).join('\n');
const code=(language:string,value:unknown)=>'```'+language+'\n'+(typeof value==='string'?value:JSON.stringify(value,null,2))+'\n```';
export function schemaMarkdown(schema:Schema|null|undefined,response=false){
 const groups=humanSchemaGroups(schema,{response});
 return groups.length?groups.map(group=>'### '+group.title+'\n\n'+(group.description?group.description+'\n\n':'')+table(group.fields.map(field=>['`'+field.name+'`',field.type,field.presence,[field.description,field.notes,field.guide?'[Practical guidance]('+field.guide+').':''].filter(Boolean).join(' '),field.example?'`'+field.example+'`':field.guide?'[See an example]('+field.guide+')':'See the request or response example.']),['Property','Type','Presence','Description','Example'])).join('\n\n'):'No additional named fields are needed here. See the practical request or response example.';
}
function parameterDescription(op:DocOperation,name:string){
 if(name==='id'&&op.group==='Shortcuts')return op.path.includes('/shortcut-executions')?'Execution identity returned by a run or status response; use the originating principal and unchanged grants.':'Saved shortcut identity from the authorized list or save response. New shortcut definitions supply their own valid unique ID.';
 if(name==='id')return 'Identity of the '+(/\/documents/.test(op.path)?'document':/\/folders/.test(op.path)?'folder':/\/tasks/.test(op.path)?'tracked task':/\/templates/.test(op.path)?'template':/\/styles/.test(op.path)?'saved style':/\/collections/.test(op.path)?'collection':/\/attachments/.test(op.path)?'attachment':/\/webhooks/.test(op.path)?'webhook subscription':'operation receipt')+'. Discover it through the matching authorized list, create or read response; a receipt ID comes from a 202 response.';
 if(name==='itemId')return 'Identity of this collection\'s '+(op.path.includes('/entries')?'entry document (documentID)':op.path.includes('/fields')?'field':'view')+', obtained from its list/create response.';
 if(name==='name')return 'Tag display name, URL-encoded as one path component. Discover names through List tags.';
 return propertyDescriptions[name]??'';
}
export function headersFor(op:DocOperation){
 const rows=[['Authorization','Required','Bearer YOUR_API_KEY','The current secret for the connection. The Bearer scheme is followed by a space and the key.'],['Accept','Recommended',op.transport==='binary'?'application/octet-stream or application/json':'application/json','Select the expected response representation.']];
 if(!['GET','HEAD'].includes(op.method))rows.push(['Content-Type','Required when sending a body',op.transport==='multipart'?'application/json or multipart/form-data':'application/json','JSON describes structured data; a multipart client supplies the boundary when transferring a file.']);
 if(op.idempotencyKey!=='not_applicable')rows.push(['Idempotency-Key',op.idempotencyKey==='required'?'Required':'Optional; required for async or attachment transfer modes','1–128 printable non-space ASCII characters','Retain for an identical retry; use a new key for a new intention.']);
 if(op.revisionHeader)rows.push(['If-Match','Required','Current shortcut revision, optionally quoted','The shortcut API uses a revision header, unlike document JSON revision fields.']);
 if(!['GET','HEAD'].includes(op.method)&&op.preferSupported!==false)rows.push(['Prefer','Optional',op.asyncEligible?'return=minimal; respond-async (comma-separated when combined)':'return=minimal','Minimal avoids readback; asynchronous mode is available only when explicitly supported.']);
 return table(rows,['Header','Presence','Value','Purpose']);
}
export function errorResolution(code:string){
 return humanErrorGuidance[code]??errorGuidance[code]??'This source-mapped error needs an authored recovery explanation. Consult its operation and do not retry a mutation without reviewing the outcome.';
}
export function responseExample(op:DocOperation){
 function sample(s:Schema,key='',depth=0):any{
  if(depth>6)return {};
  if(s.anyOf||s.oneOf){const variants=s.anyOf??s.oneOf;return sample(variants.find((v:Schema)=>v.properties&&!v.properties.status)??variants.find((v:Schema)=>v.type!=='null')??variants[0],key,depth+1);}
  if(s.properties)return Object.fromEntries(Object.entries(s.properties).filter(([name])=>!['error','operation','deletedAt'].includes(name)).map(([name,value])=>[name,sample(value as Schema,name,depth+1)]));
  if(s.type==='array')return key==='data'||key==='fields'||key==='entries'?[sample(s.items??{},'',depth+1)]:[];
  if(key==='status')return 'success';if(key==='title'||key==='name')return 'Project notes';if(key==='revision')return '12';
  if(key==='id'||/ID$/.test(key))return 'EXAMPLE_'+key.toUpperCase();if(key==='hasMore')return false;if(key==='nextOffset'||key==='nextCursor')return null;
  if(key==='node')return {type:'paragraph',content:[{type:'text',text:'Example document content'}]};
  if(key==='tipTapJSON')return {type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Example document content'}]}]};
  return sampleSchema(s,op.responseSchema??s,key);
 }
 return sample(op.responseSchema??{});
}
export function endpointSections(op:DocOperation,all:DocOperation[]):Section[]{
 const story=operationStories[op.operationId];
 const requirements=[...op.requirements,...(op.extraRequirements??[])];
 const grants=requirements.length?requirements.map(r=>'`'+r.category+'`: **'+r.action.replace('_',' & ')+'**').join(', '):'No content-category grant for this metadata operation; a valid integration key is still required.';
 const link=(id:string)=>{const other=all.find(o=>o.operationId===id);return other?'['+(operationStories[id]?.title??other.summary)+'](/docs/'+operationPath(other)+')':null;};
 const conditional=[...Object.entries(op.conditionalBodyFields??{}).map(([name,req])=>'Sending `'+name+'` additionally requires '+req.map(r=>'`'+r.category+'` '+r.action).join(', ')+'.'),...Object.entries(op.conditionalFields??{}).map(([name,req])=>'Reading `'+name+'` requires '+req.map(r=>'`'+r.category+'` '+r.action).join(', ')+'.')];
 const parameters=(op.pathParameters??[]).map(name=>['`'+name+'`','string; required',name==='date'?'YYYY-MM-DD':'1–256 characters',parameterDescription(op,name),name==='date'?'2026-12-01':'REPLACE_WITH_'+name.toUpperCase()]);
 const query=(op.queryParameters??[]).map(name=>{const s=op.querySchemas?.[name]??{};return ['`'+name+'`',humanSchemaGroups({properties:{[name]:s}})[0]?.fields[0]?.type??'Text',name==='q'||name==='id'&&op.path==='/v1/ids/resolve'?'Required':'Optional',[name==='sort'?'Choose an explicitly allowed sort field.':humanFieldDescription(name,s),humanConstraints(s)].filter(Boolean).join(' ')];});
 const examples=(op.requestExamples??[]).map(e=>'### '+e.title+'\n\n'+e.explanation+'\n\n'+code('json',e.body)).join('\n\n');
 const responseNote=op.transport==='binary'?'Default response: original or derivative file bytes. delivery=signed returns JSON with temporary download instructions.':op.method==='GET'?'Read the authorized data payload and retain identities and revisions for later operations. Where supported, fields narrows that payload.':'Read the assigned identities and revision from data. With permitted readback, data can be the updated resource; write-only keys and Prefer: return=minimal receive a minimal acknowledgment. A 202 response is only acceptance and includes an operation receipt.';
 const body=op.requestSchema&&Object.keys(op.requestSchema.properties??{}).length+Number(!!(op.requestSchema.anyOf||op.requestSchema.oneOf))>0;
 return [
 section('Overview',humanOperationOverviews[op.operationId]??story?.overview??'Authored endpoint documentation is missing.'),
 section('When to use this endpoint',story?.useCase??'Use-case documentation is missing.'),
 section('Prerequisites','Use a current key for the correct connection and Space. '+grants+'\n\n'+(parameters.length?'Obtain path identities from the authorized operations described below.':'No path resource identifier is required.')+'\n\n'+conditional.join('\n\n')),
 section('Endpoint specification',code('http',op.method+' https://YOUR_API_HOST'+(op.connectionScoped===false?'':'/connections/CONNECTION_ID')+op.path)+'\n\n'+(op.connectionScoped===false?'Use the API origin for this shortcut route. Its Bearer key still binds it to one connection and Space.':'The connection base URL is copied from Penned; append the entire path above.')+' Public documentation does not authorize execution. [Authentication](/docs/authentication) · [Permissions](/docs/permissions)'),
 section('Path parameters',parameters.length?table(parameters,['Name','Type / presence','Format','Where it comes from','Example']):'None. The connection remains identified by your API base URL.'),
 section('Query parameters',query.length?table(query,['Name','Type','Presence','Description']):'No query parameters are accepted by this operation.'),
 section('Request headers',headersFor(op)),
 section('Request body',body?schemaMarkdown(op.requestSchema)+'\n\nRequired means required in the object or request option you choose. Leave out optional update fields you are not changing. Use the [content recipes](/docs/guides/editor) for paragraphs, formatting, lists and other document content.':'No content properties are required. An empty JSON object is accepted where the mutation contract expects an empty body.'),
 section('Request examples',(examples||'This read request has no JSON body.')+'\n\nReplace every placeholder identity and revision with values from your authorized responses. These illustrative examples do not refer to live records. The language examples below use environment variables or secure configuration for credentials.'),
 section('Response overview',op.group==='Shortcuts'?'The outer data envelope contains the documented shortcut-service result. Listing returns an inner data array and nextCursor. Saved-definition writes return a full definition only with shortcuts read; otherwise they return identity/revision metadata. Runtime execution returns an ExecutionResult, while status/results return a stored receipt whose outputs may be redacted. This API does not use the resource dispatcher\'s Prefer or 202 receipt contract.':responseNote),
 section('Response properties',schemaMarkdown(op.responseSchema,true)+'\n\nReturned fields can vary with the result, readback permissions and field selection. A missing field does not mean its stored value is empty.'),
 section('Response examples','Illustrative response shape; identities are non-secret placeholders, not existing records.\n\n'+code('json',responseExample(op))+(op.asyncEligible?'\n\nAsynchronous acceptance (202):\n\n'+code('json',{data:{operationID:'EXAMPLE_RECEIPT_ID',status:'pending'}}):'')+'\n\nStructured failure example:\n\n'+code('json',{error:{code:'invalid_key',message:'Request could not be completed',requestId:'req-example'}})),
 section('Behavior and considerations',[...(op.rules??[]).map(rule=>humanRules[rule]??rule),'Valid requests must also satisfy the permissions, resource relationships and content rules described for this operation.',...(op.asyncEligible?['For expensive work, Prefer: respond-async returns 202; poll the receipt with the originating key and unchanged grants.']:[]),'For safe retries, read [revisions and idempotency](/docs/guides/revisions). Native device display follows existing synchronization; it is not guaranteed by an HTTP acknowledgment.'].map(x=>'- '+x).join('\n')),
 section('Error handling','These codes are traced to the operation and its shared execution/service paths. A code may apply only to a request variant; it is not a promise that every failure occurs on every call.\n\n'+table((op.errors??[]).map(e=>[String(e.status),'[`'+e.code+'`](/docs/errors#'+slug(e.code)+')',errorResolution(e.code)]),['HTTP status','Code','Recovery'])+'\n\nRetain error.requestId for support. Successful HTTP status is not an asynchronous completion signal.'),
 section('Related operations',[(op.related??[]).map(link).filter(Boolean).map(x=>'- '+x).join('\n'),'[Resource guide](/docs/guides/'+slug(op.group)+') · [Data model](/docs/data-models/'+slug(op.group)+') · [Core concepts](/docs/concepts) · [Glossary](/docs/glossary)'].join('\n\n'))
 ];
}
export function publishDocumentation(operations:DocOperation[],permissionContract:any,editor:any):Publication{
 const all=operations.filter(o=>o.enabled),issues:Publication['coverage']['issues']=[],pages:Page[]=[];
 const groups=[...new Set(all.map(o=>o.group))];
 const add=(path:string,title:string,summary:string,category:string,sections:Section[],extras:Partial<Page>={})=>pages.push({path,title,summary,category,sections,...extras});
 const list=(items:{path:string;title:string;summary:string}[])=>items.map(p=>'- ['+p.title+'](/docs/'+p.path+') — '+p.summary).join('\n');
 for(const guide of guides){
  const related=(guide.operations??[]).flatMap(id=>all.find(o=>o.operationId===id)?[all.find(o=>o.operationId===id)!]:[]);
  add(guide.path,guide.title,guide.summary,guide.path.startsWith('guides/')?'Guides':'Learn',guide.sections.map(s=>({...section(s.title,s.body),...(s.id?{id:s.id}:{})})).concat(guide.path==='guides/editor'?contentGuideSections(editor):[]).concat(related.length?[section('Related API operations',related.map(o=>'- ['+operationStories[o.operationId]?.title+'](/docs/'+operationPath(o)+')').join('\n'))]:[]));
 }
 for(const group of groups){
  const original=resourceStories[group],story=group==='Blocks'?{...original,model:'Documents contain paragraphs, headings, lists, images and other supported blocks. Each existing block has an ID you can use to read, edit or move it without replacing the whole document.',considerations:'Use the content recipes for new blocks. Keep IDs, formatting, settings and nested content when editing existing blocks. A nested Page or Card points to another document rather than containing that document body.'}:original,items=all.filter(o=>o.group===group);
  if(!story)issues.push({issue:'Missing resource guide: '+group});
  const guidePath='guides/'+slug(group);
  const resourceSections=[section('What this resource represents',story?.summary??''),section('Structure and relationships',story?.model??''),section('Supported operations',items.map(o=>'- ['+(operationStories[o.operationId]?.title??o.summary)+'](/docs/'+operationPath(o)+') — '+o.method+' '+o.path).join('\n')),section('Permissions',items.map(o=>'- **'+(operationStories[o.operationId]?.title??o.summary)+'**: '+[...o.requirements,...(o.extraRequirements??[])].map(r=>r.category+' '+r.action).join(', ')).join('\n')+'\n\n[Understand explicit dependencies and write-only readback](/docs/permissions).'),section('Implementation considerations',story?.considerations??''),section('Related resources',(story?.related??[]).filter(g=>groups.includes(g)).map(g=>'- ['+g+'](/docs/guides/'+slug(g)+')').join('\n'))];
  if(!pages.some(p=>p.path===guidePath))add(guidePath,group,story?.summary??'', 'Resources',resourceSections,{group});
  else pages.find(p=>p.path===guidePath)!.sections.push(...resourceSections);
  add('reference/'+slug(group),group+' API reference',story?.summary??'','Reference',resourceSections,{group});
  add('data-models/'+slug(group),group+' data models','The fields you provide and receive, with practical guidance. Full contracts remain available in downloads.','Data models',items.map(o=>({...section(operationStories[o.operationId]?.title??o.summary,'['+o.method+' '+o.path+'](/docs/'+operationPath(o)+')\n\n'+(o.requestSchema?'### Request\n\n'+schemaMarkdown(o.requestSchema)+'\n\n':'')+'### Response\n\n'+schemaMarkdown(o.responseSchema,true)),disclosure:true})),{group});
 }
 for(const op of all){
  if(!operationStories[op.operationId])issues.push({operation:op.operationId,issue:'Missing individual endpoint enrichment'});
  for(const [location,schema] of [['request',op.requestSchema],['response',op.responseSchema]] as const)for(const row of schemaRows(schema))if(!row.description)issues.push({operation:op.operationId,path:location+'.'+row.path,issue:'Missing property description'});
  for(const name of op.pathParameters??[])if(!parameterDescription(op,name))issues.push({operation:op.operationId,path:name,issue:'Missing path parameter description'});
  for(const name of op.queryParameters??[])if(!propertyDescriptions[name])issues.push({operation:op.operationId,path:name,issue:'Missing query description'});
  if(op.responseCoverage!=='source_mapped')issues.push({operation:op.operationId,issue:'Incomplete response contract'});
  if(!['GET','HEAD'].includes(op.method)&&!op.requestExamples?.length)issues.push({operation:op.operationId,issue:'Missing validated practical example'});
  if(Object.keys(renderExamples(op)).length<7)issues.push({operation:op.operationId,issue:'Incomplete language examples'});
  if(!op.requirements)issues.push({operation:op.operationId,issue:'Missing permission contract'});
  add(operationPath(op),operationStories[op.operationId]?.title??op.summary,humanOperationOverviews[op.operationId]??operationStories[op.operationId]?.overview??op.summary,'Endpoint',endpointSections(op,all),{operationId:op.operationId,group:op.group});
 }
 const recipePages=(recipes:Recipe[],category:string)=>{
  for(const recipe of recipes){
   if(!recipe.steps.every(s=>all.some(o=>o.operationId===s.operation)))continue;
   add(category.toLowerCase()+'/'+recipe.slug,recipe.title,recipe.summary,category,[section('Purpose and prerequisites',recipe.summary+'\n\n'+recipe.prerequisites),...recipe.steps.map((s,i)=>{const op=all.find(o=>o.operationId===s.operation)!;return section('Step '+(i+1)+': '+operationStories[s.operation]?.title,s.why+'\n\n['+op.method+' '+op.path+'](/docs/'+operationPath(op)+')\n\n'+code('shell',renderExamples(op).Shell??renderExamples(op).cURL));}),section('Expected outcome and recovery',recipe.recovery)]);
  }
 };
 recipePages(tutorials,'Tutorials');recipePages(workflows,'Workflows');
 const errors=new Map(all.flatMap(o=>(o.errors??[]).map(e=>[e.code,e] as const)));
 for(const e of errors.values())if(!errorGuidance[e.code])issues.push({path:'errors#'+slug(e.code),issue:'Missing authored error explanation'});
 add('errors','Errors and recovery','Recognize failures, protect data and choose an actionable next step.','Reference',[section('Read an error response','Resource API failures use error.code, error.message and error.requestId. Shortcut validation errors may omit message; runtime action failures can instead appear inside a successful HTTP response with state=failed and error.code. Inspect both HTTP status and the documented execution state. Codes are the programmatic discriminator; messages intentionally avoid private internals. Do not blindly retry an ambiguous mutation.\n\n'+code('json',{error:{code:'stale_revision',message:'Request could not be completed',requestId:'req-example'}})),...[...errors.values()].sort((a,b)=>a.status-b.status||a.code.localeCompare(b.code)).map(e=>section(e.code,'**HTTP status when propagated: '+[...new Set(all.flatMap(o=>(o.errors??[]).filter(x=>x.code===e.code).map(x=>x.status)))].sort().join(', ')+'**\n\n'+errorResolution(e.code)+'\n\nApplicable source paths: '+all.filter(o=>o.errors?.some(x=>x.code===e.code)).map(o=>'['+(operationStories[o.operationId]?.title??o.summary)+'](/docs/'+operationPath(o)+')').join(', ')))]);
 add('glossary','Glossary','Plain-language definitions for the terms used throughout the reference.','Learn',Object.entries(glossary).map(([term,definition])=>section(term,definition)));
 const availableTypes=contentTypes.filter(type=>editor?.nodes?.[type.name]);
 add('data-models/editor','Supported document content','Choose the content you want to create, use a working example, and preserve existing settings when editing.','Data models',[
  {...section('Create the content you need','[Content recipes](/docs/guides/editor) show how to create paragraphs, formatting, lists, containers and tables. Start with a working example, then change its text and the options you need.'),id:'using-this-schema'},
  section('Content you can work with',availableTypes.length?table(availableTypes.map(type=>[type.label,'`'+type.name+'`',type.description]),['Content','Request type','When to use it']):'Browse the public documentation for content examples. The content available to this connection follows its permissions.'),
  section('Text formatting',Object.entries(formattingGuidance).filter(([name])=>editor?.marks?.[name]).map(([name,description])=>'- **'+name+'**: '+description).join('\n')+(editor?.marks?.link?'\n\n[See formatted text and a link](/docs/guides/editor#text-formatting).':'')),
  section('Editing without losing content','Read the existing block first. Keep its type, ID, settings, formatting and child blocks unless you are intentionally changing them. Use a move operation when only changing placement. A table keeps its cells, a list keeps its items, and a container keeps its nested content.'),
  {...section('Choose your next step','[Write document content](/docs/guides/editor) · [Understand document relationships](/docs/concepts) · [Find an operation](/docs/reference)'),id:'registered-contract'}
 ]);
 add('data-models/permissions','Permission contract','Supported access modes and explicitly required dependencies.','Data models',[section('Permission categories and modes',table(Object.entries(permissionContract.categories).map(([category,modes])=>['`'+category+'`',(modes as string[]).map(mode=>mode==='read_write'?'Read and write':mode==='read'?'Read':'Write').join(', ')]),['Category','Supported access'])),section('Explicit dependencies',table(Object.entries(permissionContract.dependencies).map(([category,parents])=>['`'+category+'`',(parents as string[]).map(parent=>'`'+parent+'`').join(', '),'Grant the required parent access explicitly; it is not silently added.']),['Category','Also needs','What to configure'])),section('How grants apply','[Permissions](/docs/permissions) explains write-only readback, dependency confirmation and conditional body access. A category name does not imply an enabled endpoint.')]);
 for(const name of Object.keys(editor?.nodes??{}))if(!availableTypes.some(type=>type.name===name)&&!supportingContentTypes.has(name))issues.push({path:'data-models/editor',issue:'Registered content type needs human guidance or explicit supporting-type classification: '+name});
 for(const name of Object.keys(editor?.marks??{}))if(!formattingGuidance[name])issues.push({path:'data-models/editor',issue:'Registered formatting needs human guidance: '+name});
 const index=(path:string,title:string,summary:string,category:string,predicate:(p:Page)=>boolean)=>add(path,title,summary,category,[section('Explore',list(pages.filter(predicate)))]);
 index('reference','API reference','Every enabled public HTTP operation, grouped by resource.','Reference',p=>p.category==='Reference'&&p.group!==undefined);
 index('guides','Resource guides','Understand content relationships before choosing an operation.','Learn',p=>p.path.startsWith('guides/'));
 index('tutorials','Step-by-step tutorials','Build useful integrations with clear prerequisites and request sequences.','Learn',p=>p.category==='Tutorials');
 index('workflows','Workflow recipes','Connect multiple operations with explicit identities, revisions and recovery.','Learn',p=>p.category==='Workflows');
 index('data-models','Data models','Understand the fields you send and receive, supported document content, and permission choices.','Reference',p=>p.category==='Data models');
 const fingerprint=createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0,16);
 add('changelog','Contract version and changelog','A reproducible identity for the contract in this generated publication.','Reference',[section('Current publication','Public namespace: **/v1**. Documentation format: **2**. Contract fingerprint: `'+fingerprint+'`. Enabled operations: **'+all.length+'**. This fingerprint changes when the published technical catalog changes.'),section('Historical changes','No dated API release history is asserted by this generator. Compare version-controlled contract artifacts and release notes for actual past changes. A documentation redesign is not evidence that an endpoint changed behavior.'),section('Compatibility','Stable page slugs are authored independently of titles. Preserve them when updating descriptions. Keep explicit redirects for intentional route changes. Disabled or removed operations are not silently executable.')]);
 add('exports','Documentation downloads','Save a readable guide or download integration files for your tools. Exports never contain an API secret.','Reference',[section('Available formats','Read offline with [Markdown](/docs/exports/markdown), or import requests into [Postman](/docs/exports/postman).\n\nMachine-readable integration files: [OpenAPI 3.1](/docs/exports/openapi) · [AI integration bundle](/docs/exports/agent) · [AI reading index](/docs/exports/llms) · [Complete AI reference](/docs/exports/llms-full) · [Editor integration definitions](/docs/exports/editor). These downloads are intended for development tools and automated integrations, not required reading for the content guide.'),section('Public versus private scope','Public exports describe enabled contracts without private connection names, records or credentials. Authorized connection exports include the connection URL and granted operations only. A saved export is a snapshot; authorization is checked again when executing.'),section('Apple Shortcuts','Apple Shortcuts documentation is intentionally separate. Its dedicated generator can supply a navigation link without adding Shortcuts instructions to the general API or AI bundle.')]);
 add('','Penned API','Connect your documents to the tools and workflows you use.','Home',[section('Start with a Space','Read and organize documents, edit structured blocks, build collections, work with tracked tasks and transfer files through a permission-scoped connection. Start with a safe read, then choose the operations your integration needs.'),section('Build your first integration','[Your first request](/docs/getting-started) · [Authentication](/docs/authentication) · [Permissions](/docs/permissions) · [Core concepts](/docs/concepts)'),section('Explore resources',groups.map(g=>'- ['+g+'](/docs/reference/'+slug(g)+') — '+resourceStories[g]?.summary).join('\n')),section('Learn by doing',list(pages.filter(p=>p.category==='Tutorials'))),section('Common workflows',list(pages.filter(p=>p.category==='Workflows'))),section('Developer essentials','[API reference](/docs/reference) · [Data models](/docs/data-models) · [Errors](/docs/errors) · [Downloads](/docs/exports) · [FAQ](/docs/faq)')]);
 const paths=new Set(pages.map(p=>p.path));
 for(const page of pages){
  if(pages.filter(p=>p.path===page.path).length!==1)issues.push({path:page.path,issue:'Duplicate permanent route'});
  for(const content of page.sections){
   if(/\|\s*`?(?:data\.)?(?:tipTapJSON|node)\.(?:content|attrs|marks)/.test(content.body)||/"\$(?:schema|defs|ref)"\s*:/.test(content.body))issues.push({path:page.path+'#'+content.id,issue:'Machine editor schema leaked into human-facing content'});
  }
  for(const match of page.sections.flatMap(s=>[...s.body.matchAll(/\]\(\/docs(?:\/([^\s)#]*))?(?:#([^\s)]*))?\)/g)])){
   const path=match[1]??'';if(path.startsWith('exports/'))continue;
   const target=pages.find(p=>p.path===path);
   if(!paths.has(path)||match[2]&&!target?.sections.some(s=>s.id===match[2]))issues.push({path:page.path,issue:'Broken documentation link: '+match[0]});
  }
 }
 const order=['','getting-started','authentication','permissions','concepts','guides',...pages.filter(p=>p.path.startsWith('guides/')).map(p=>p.path),'tutorials',...pages.filter(p=>p.category==='Tutorials').map(p=>p.path),'workflows',...pages.filter(p=>p.category==='Workflows').map(p=>p.path),'reference',...groups.flatMap(group=>['reference/'+slug(group),...all.filter(o=>o.group===group).map(operationPath)]),'data-models',...pages.filter(p=>p.category==='Data models').map(p=>p.path),'errors','glossary','faq','changelog','exports'];
 pages.sort((a,b)=>order.indexOf(a.path)-order.indexOf(b.path));
 for(const page of pages)if(new Set(page.sections.map(s=>s.id)).size!==page.sections.length)issues.push({path:page.path,issue:'Duplicate heading anchors'});
 const words=(body:string)=>[...new Set(body.match(/[A-Za-z0-9_/:.{}-]+/g)??[])].join(' ');
 return {version:2,fingerprint,pages,coverage:{complete:issues.length===0,operations:all.length,resources:groups.length,pages:pages.length,issues},search:pages.flatMap(p=>[{path:p.path,title:p.title,category:p.category,summary:p.summary,text:words(p.sections.map(s=>s.title+' '+s.body).join(' '))},...p.sections.map(s=>({path:p.path+'#'+s.id,title:p.title+' / '+s.title,category:p.category,summary:s.body.replace(/[`#*|]/g,'').slice(0,200),text:words(s.title+' '+s.body)}))])};
}
export function publicationMarkdown(publication:Publication){return publication.pages.map(p=>'# '+p.title+'\n\n'+p.summary+'\n\n'+p.sections.map(s=>'## '+s.title+'\n\n'+s.body).join('\n\n')).join('\n\n---\n\n')+'\n';}

// Machine bundles deliberately retain the full contracts. Never render this
// appendix into website pages, search records or the human Markdown reference.
export function machineReferenceMarkdown(operations:DocOperation[],editor?:unknown){
 return '# Complete machine-readable contracts\n\n'+operations.map(op=>'## '+op.operationId+'\n\n'+code('json',{operationId:op.operationId,method:op.method,path:op.path,requirements:op.requirements,extraRequirements:op.extraRequirements,conditionalBodyFields:op.conditionalBodyFields,conditionalFields:op.conditionalFields,pathParameters:op.pathParameters,querySchemas:op.querySchemas,requestSchema:op.requestSchema,responseSchema:op.responseSchema,responses:op.responses})).join('\n\n')+(editor?'\n\n## Registered editor contract\n\n'+code('json',editor):'');
}
