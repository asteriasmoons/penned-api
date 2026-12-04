import type {DocOperation,Schema} from './documentation-policy.js';
import {activities,type Activity,type Input,type RequestLesson} from './documentation-activities.js';
import {renderExamples} from './documentation-examples.js';
import {topics,topicFor,activityHelp} from './documentation-lessons.js';
import {z} from 'zod';
import {publicBlockSchema} from './public-content.js';
export {topicFor} from './documentation-lessons.js';
export function topicsFor(items:DocOperation[]){return topics.flatMap(topic=>{const selected=topic.operations.flatMap(id=>items.find(op=>op.operationId===id)?[items.find(op=>op.operationId===id)!]:[]);return selected.length?[{...topic,items:selected}]:[];});}
const authored=new Map(activities.map(a=>[a.id,a]));
export const publicInstructions='Use only the published public operations. Get the connection URL and key from Penned. Keep the key secret and send it only to the configured Penned API host. Choose the intended Space before making changes. Example IDs, revisions, file URLs and webhook secrets are illustrative; obtain actual values as explained in each activity. Follow the activity\'s steps, use its examples, and ask before destructive changes. API success does not guarantee an app has already displayed the result. Do not infer private endpoints, editor definitions or additional capabilities. A public reference grants no access; every request still needs the configured permissions.';
export function authoredActivity(id:string){const a=authored.get(id);if(!a)throw new Error('Public activity must be intentionally authored: '+id);return a;}
export const activityGroups:Record<string,{title:string;intro:string}>={
 Identity:{title:'Connect Penned',intro:'Choose the right Space and check the access your key has.'},Documents:{title:'Create and organize documents',intro:'Capture writing, find pages, organize nested documents and recover earlier work.'},Blocks:{title:'Write and edit content',intro:'Add a paragraph, build a section or update one block without replacing the whole page.'},Folders:{title:'Organize folders',intro:'Create a place for your documents and move existing content into it.'},'Daily Notes':{title:'Keep a daily journal',intro:'Prepare a dated note from a chosen template and add your writing.'},Tasks:{title:'Manage tasks',intro:'Capture follow-ups, choose a schedule and complete the right task instance.'},Templates:{title:'Reuse templates',intro:'Start a page from reusable writing or prepare your own template.'},Styles:{title:'Apply saved styles',intro:'Choose an existing style and use it on a document.'},Collections:{title:'Build collections',intro:'Create a reading list or tracker with meaningful fields, views and entries.'},Attachments:{title:'Work with files',intro:'Upload a file, display it in a document and download it later.'},Search:{title:'Find your content',intro:'Search by words or resolve an item you already have.'},Tags:{title:'Find tagged writing',intro:'Choose an existing tag and find where it appears.'},Operations:{title:'Follow integration updates',intro:'Read change notifications or check a request that was accepted for later completion.'},Webhooks:{title:'Receive notifications',intro:'Connect a verified HTTPS receiver to changes your key can read.'},Shortcuts:{title:'Run Penned automations',intro:'Choose a prepared shortcut, provide its inputs and use its results.'}
};
function properties(s:any):Set<string>{
 const names=new Set<string>(Object.keys(s?.properties??{}));
 for(const v of s?.anyOf??s?.oneOf??[])for(const name of properties(v))names.add(name);
 return names;
}
let publishedBlockContract:Schema|undefined;
const blockContract=()=>publishedBlockContract??(publishedBlockContract={...z.toJSONSchema(publicBlockSchema,{io:'input',cycles:'ref',unrepresentable:'any'}),$id:'urn:penned:public-block:v1'} as Schema);
const inputSchema=(f:Input):Schema=>f.name==='block'?{...blockContract(),description:f.description}:({type:f.types?[...f.types,...(f.nullable?['null']:[])]:f.nullable?[f.type,'null']:f.type,description:f.description,...(f.choices?{enum:f.choices}:{}),...(f.example!==undefined?{example:f.example}:{}),...(f.type==='array'||f.types?.includes('array')?{items:{}}:{})});
const commonList:Input[]=[{name:'limit',type:'integer',description:'How many results to request, up to 1000.'},{name:'offset',type:'integer',description:'For the next page, use pagination.nextOffset from the previous response.'},{name:'fields',type:'string',description:'Optional comma-separated names of the result values you need, such as id,title,revision.'},{name:'sort',type:'string',description:'A supported field to sort by. Use a field named in this activity, or id, createdAt or updatedAt.'},{name:'order',type:'string',description:'asc sorts forward; desc sorts in reverse.',choices:['asc','desc']},{name:'createdFrom',type:'string',description:'Only items created at or after this ISO 8601 date/time.'},{name:'createdTo',type:'string',description:'Only items created at or before this ISO 8601 date/time.'},{name:'modifiedFrom',type:'string',description:'Only items last updated at or after this ISO 8601 date/time.'},{name:'modifiedTo',type:'string',description:'Only items last updated at or before this ISO 8601 date/time.'}];
export type PublicActivity=Activity&{inputs:Input[];queries:Input[];help:string};
export function activityFor(op:DocOperation):PublicActivity{
 const a=structuredClone(authoredActivity(op.operationId));
 const allowed=properties(op.requestSchema);
 a.inputs=a.inputs.filter(f=>allowed.has(f.name));
 const lesson=(l:RequestLesson)=>({...l,...(l.body&&typeof l.body==='object'&&!Array.isArray(l.body)?{body:Object.fromEntries(Object.entries(l.body).filter(([name])=>allowed.has(name)))}:{})});
 a.first=lesson(a.first);
 a.options=a.options.filter(l=>!l.body||Object.keys(l.body).every(name=>allowed.has(name))).map(lesson);
 a.queries=[...a.queries,...(a.responseKind==='list'?commonList:[])].filter((f,i,all)=>op.queryParameters?.includes(f.name)&&all.findIndex(x=>x.name===f.name)===i);
 const help=activityHelp[op.operationId];if(!help)throw new Error('Author practical recovery guidance: '+op.operationId);
 topicFor(op.operationId);
 return {...a,help};
}
export function executionView(op:DocOperation):DocOperation{
 const a=activityFor(op);
 const inputs=Object.fromEntries(a.inputs.map(f=>[f.name,inputSchema(f)]));
 const bodies=[a.first,...a.options].flatMap(l=>l.body?[l.body]:[]);
 const required=a.inputs.filter(f=>f.required&&bodies.every(body=>Object.hasOwn(body,f.name))).map(f=>f.name);
 const mutation=!['GET','HEAD'].includes(op.method);
 const sample=a.first;
 return {operationId:op.operationId,method:op.method,path:op.path,group:op.group,summary:a.title,description:a.goal,enabled:op.enabled,availability:op.availability,requirements:op.requirements,extraRequirements:op.extraRequirements,pathParameters:op.pathParameters,queryParameters:a.queries.map(f=>f.name),querySchemas:Object.fromEntries(a.queries.map(f=>[f.name,inputSchema(f)])),requestSchema:mutation?{type:'object',description:a.opaqueRequest??sample.explanation,properties:inputs,required,additionalProperties:!!a.opaqueRequest}:null,requestExample:sample.body,requestExamples:sample.body===undefined?[]:[{title:sample.title,explanation:sample.explanation,body:sample.body}],exampleValidated:sample.body!==undefined,idempotencyKey:op.group==='Shortcuts'?op.idempotencyKey:'not_applicable',transport:op.transport,connectionScoped:op.connectionScoped,revisionHeader:op.revisionHeader,preferSupported:op.preferSupported,playgroundSupported:op.playgroundSupported,asyncEligible:op.asyncEligible};
}
export function examplesFor(op:DocOperation,lesson?:RequestLesson){
 const a=activityFor(op),l=lesson??a.first;
 return l.code?{[l.code.language==='javascript'?'JavaScript':l.code.language]:l.code.source}:renderExamples(executionView(op),l);
}
export function publicOperation(op:DocOperation){
 const a=activityFor(op),view=executionView(op);
 return {operationId:op.operationId,method:op.method,path:op.path,group:topicFor(op.operationId).title,title:a.title,summary:a.goal,when:a.when,prerequisites:a.needs,permissions:[...op.requirements,...(op.extraRequirements??[])],connectionScoped:op.connectionScoped!==false,parameters:a.queries.map(f=>({name:f.name,in:'query',...inputSchema(f)})),requestSchema:view.requestSchema,requestExamples:[a.first,...a.options].filter(l=>l.body!==undefined).map(l=>({title:l.title,explanation:l.explanation,body:l.body})),result:{explanation:a.after,example:a.result},examples:examplesFor(op),problems:a.problems,help:a.help};
}
const publicResponse=(a:Activity)=>({type:'object',description:a.after,properties:{data:{type:a.responseKind==='list'||a.responseKind==='cursor'?'array':'object',description:a.after}},additionalProperties:true});
export function publicOpenAPI(items:DocOperation[],baseURL?:string){
 const base=baseURL??'https://api.penned.im/connections/CONNECTION_ID';
 const created=new Set(['post_v1_documents','post_v1_folders','post_v1_tasks','post_v1_templates','post_v1_collections','post_v1_attachments','post_v1_webhooks','post_v1_documents_documentId_blocks','post_v1_documents_documentId_blocks_batch','post_v1_documents_id_duplicate','post_v1_templates_id_instantiate','post_v1_templates_id_save_copy']);
 const paths:Record<string,any>={};
 for(const op of items.filter(o=>o.enabled)){
  const a=activityFor(op),view=executionView(op);
  if(view.requestSchema?.properties?.block)view.requestSchema.properties.block={$ref:'#/components/schemas/PennedBlock',description:'One public Penned block Dictionary. Omit IDs for new content.'};
  if(view.requestSchema?.properties?.content)view.requestSchema.properties.content={description:'Text for text/markdown, or an Array of public Penned block Dictionaries for blocks.',anyOf:[{type:'string'},{type:'array',items:{$ref:'#/components/schemas/PennedBlock'}}]};
  const parameters:any[]=[...(op.pathParameters??[]).map(name=>({name,in:'path',required:true,description:a.needs.join(' ')||a.first.explanation,schema:{type:'string'}})),...a.queries.map(f=>({name:f.name,in:'query',required:!!f.required,description:f.description,schema:inputSchema(f)}))];
  if(op.group==='Shortcuts'&&op.idempotencyKey==='required')parameters.push({name:'Idempotency-Key',in:'header',required:true,description:'Follow the separate prepared-shortcut execution instructions.',schema:{type:'string'}});
  if(!['GET','HEAD'].includes(op.method)&&op.preferSupported!==false)parameters.push({name:'Prefer',in:'header',required:false,description:'return=minimal requests a short confirmation. Only supported longer requests accept respond-async.',schema:{type:'string',enum:op.asyncEligible?['return=minimal','respond-async','return=minimal, respond-async']:['return=minimal']}});
  if(op.revisionHeader)parameters.push({name:'If-Match',in:'header',required:true,description:'Copy revision from the latest read of this saved shortcut.',schema:{type:'string'}});
  const content=a.responseKind==='binary'?{'application/octet-stream':{schema:{type:'string',format:'binary'}},'application/json':{schema:{type:'object',description:'With delivery=signed, data contains url and expiresIn. Use that temporary URL without Penned authorization.'}}}:{'application/json':{schema:publicResponse(a),...(a.result?{example:a.result}:{})}};
  const responses:Record<string,any>={[created.has(op.operationId)?'201':'200']:{description:a.after,content}};
  if(op.asyncEligible)responses['202']={description:'Accepted, not finished. Copy operationID and check the accepted request with the same key.',content:{'application/json':{example:{data:{operationID:'request-copy-journal',status:'pending'}}}}};
  if(op.transport==='multipart')responses['201']={description:'With signed mode, follow the returned upload instructions before completing the upload.',content:{'application/json':{schema:{type:'object',properties:{data:{type:'object',description:'uploadID, url, method, headers and expiresAt are the temporary transfer instructions.'}}}}}};
  responses['401']={description:'The API key was not accepted. Check your current secret and Authorization header.'};
  responses['403']={description:'The key cannot access the selected activity or item. Review its permissions in Penned.'};
  responses['422']={description:'Check your request against this activity\'s examples and required values.'};
  responses['429']={description:'Slow down and honor Retry-After when provided.'};
  const entry:any={operationId:op.operationId,summary:a.title,description:a.goal+'\n\n'+a.needs.join(' ')+'\n\nPermissions: '+[...op.requirements,...(op.extraRequirements??[])].map(r=>r.category+' '+r.action).join(', '),tags:[topicFor(op.operationId).title],parameters,responses};
  if(!['GET','HEAD'].includes(op.method)&&(a.first.body!==undefined||a.opaqueRequest))entry.requestBody={required:true,content:{'application/json':{schema:view.requestSchema,...(a.first.body!==undefined?{example:a.first.body}:{})}}};
  if(op.transport==='multipart')entry.requestBody.content['multipart/form-data']={schema:{type:'object',description:'Send your file as the file part. Include documentID for /v1/attachments and revision when replacing.',properties:{file:{type:'string',format:'binary'},documentID:{type:'string'},revision:{type:'string'}},required:['file']}};
  if(op.connectionScoped===false)entry.servers=[{url:new URL(base).origin}];
  (paths[op.path]??={})[op.method.toLowerCase()]=entry;
 }
 return {openapi:'3.1.0',info:{title:'Penned API',version:'1.0.0',description:'Public integration reference for supported activities. Penned assigns new IDs and manages retry protection. Examples show what to send and the relevant results. Responses may include additional values.'},servers:[{url:base}],security:[{bearerAuth:[]}],components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer'}},schemas:{PennedBlock:blockContract()}},paths};
}
export function publicPostman(items:DocOperation[],baseURL?:string){
 const groups=new Map<string,any[]>();
 for(const op of items.filter(o=>o.enabled)){
  const a=activityFor(op),lesson=a.first;
  const path=op.path.replace(/\{([^}]+)\}/g,(_m,name)=>'{{'+name+'}}');
  const query=lesson.query??{};
  const header=[{key:'Authorization',value:'Bearer {{apiKey}}'},...(lesson.body!==undefined?[{key:'Content-Type',value:'application/json'}]:[]),...(op.preferSupported!==false&&!['GET','HEAD'].includes(op.method)?[{key:'Prefer',value:'return=minimal'}]:[]),...(op.group==='Shortcuts'&&(op.idempotencyKey==='required'||lesson.headers?.['Idempotency-Key'])?[{key:'Idempotency-Key',value:'{{requestKey}}'}]:[]),...Object.entries(lesson.headers??{}).filter(([key])=>key.toLowerCase()!=='idempotency-key').map(([key,value])=>({key,value})),...(op.revisionHeader?[{key:'If-Match',value:'{{revision}}'}]:[])];
  const request:any={method:op.method,header,url:{raw:(op.connectionScoped===false?'{{apiOrigin}}':'{{baseUrl}}')+path+(Object.keys(query).length?'?'+new URLSearchParams(query):''),query:Object.entries(query).map(([key,value])=>({key,value}))},description:[a.goal,...a.needs,lesson.explanation,a.opaqueRequest??''].join('\n\n')};
  if(lesson.body!==undefined)request.body={mode:'raw',raw:JSON.stringify(lesson.body,null,2),options:{raw:{language:'json'}}};
  const group=topicFor(op.operationId).title;
  const list=groups.get(group)??[];list.push({name:a.title,request,response:[]});groups.set(group,list);
 }
 const parameters=[...new Set(items.flatMap(op=>op.pathParameters??[]))];
 return {info:{name:'Penned API',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',description:'Read each request\'s instructions first. Replace illustrative IDs with values found in your Space. Prepared-shortcut saves need the complete definition described in the guide.'},auth:{type:'bearer',bearer:[{key:'token',value:'{{apiKey}}',type:'string'}]},variable:[{key:'baseUrl',value:baseURL??'https://api.penned.im/connections/CONNECTION_ID'},{key:'apiOrigin',value:baseURL?new URL(baseURL).origin:'https://api.penned.im'},{key:'apiKey',value:''},...(items.some(op=>op.group==='Shortcuts')?[{key:'requestKey',value:''}]:[]),{key:'revision',value:''},...parameters.map(key=>({key,value:''}))],item:[...groups].map(([name,item])=>({name,item}))};
}
// Strict output audit, not an authoring substitute. Public output is allowlisted
// above; this additionally refuses recognizable private artifacts in any format.
export function publicationIssues(value:unknown,path='publication'):string[]{
 const issues:string[]=[];
 const forbidden=new Set(['topNode','nodes','actions','tipTapJSON','attrs','marks','configurationJSON','bundleSHA256','shippingBundleSHA256','responseCoverage','scopeRule','grant_hash','request_json','metadataJSON','appearanceJSON','cardStyleJSON','relativePath','previewPath','conditionalBodyFields','conditionalFields','minimalResponseSchema','readbackRequirements','evidence']);
 const visit=(v:any,p:string,publicContract=false)=>{
  if(!v||typeof v!=='object')return;
  const reviewed=publicContract||v.$id==='urn:penned:public-block:v1';
  for(const [k,child]of Object.entries(v)){
   if(forbidden.has(k))issues.push(p+'.'+k+' is private');
   if(['$defs','$schema'].includes(k)&&!reviewed)issues.push(p+'.'+k+' is not part of the reviewed public block contract');
   if(k==='$ref'&&!reviewed&&(typeof child!=='string'||!/^#\/components\/schemas\/PennedBlock(?:\/|$)/.test(child)))issues.push(p+'.'+k+' references an unreviewed contract');
   visit(child,p+'.'+k,reviewed);
  }
 };
 visit(value,path);
 const serialized=typeof value==='string'?value:JSON.stringify(value);
 if(/tipTapJSON|metadataJSON|configurationJSON|registered-schema\.json|CREATE TABLE|SELECT .+ FROM |recursive reference|Your value|YOUR_FOLDERID|YOUR_OPERATIONID|Complete JSON Schema|class="cell-label"|class="property-name"/.test(serialized))issues.push(path+' contains private, generic or inspector content');
 return issues;
}
