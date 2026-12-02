export type GrantMap=Readonly<Record<string,string>>;
export type Requirement={category:string;action:string};
export type Schema=Record<string,any>;
export type DocOperation={
 operationId:string;method:string;path:string;group:string;summary:string;enabled:boolean;availability:string;requirements:Requirement[];
 scopeRule?:string;extraRequirements?:Requirement[];readbackRequirements?:Requirement[];description?:string;source?:unknown;
 pathParameters?:string[];queryParameters?:string[];querySchemas?:Record<string,Schema>;requestSchema?:Schema|null;responseSchema?:Schema|null;minimalResponseSchema?:Schema;
 responses?:Record<string,any>;requestExample?:unknown;exampleValidated?:boolean;asyncEligible?:boolean;revisionRequired?:boolean;idempotencyKey?:string;
 transport?:string;rules?:string[];errors?:{status:number;code:string}[];responseCoverage?:string;responseFields?:string[];conditionalFields?:Record<string,Requirement[]>;conditionalQueries?:Record<string,Requirement[]>;conditionalBodyFields?:Record<string,Requirement[]>;related?:string[];dependency?:string|null;
 requestExamples?:{title:string;explanation:string;body:unknown}[];
 connectionScoped?:boolean;revisionHeader?:boolean;preferSupported?:boolean;playgroundSupported?:boolean;
};
const grant=(g:GrantMap,r:Requirement)=>Object.hasOwn(g,r.category)&&(g[r.category]===r.action||g[r.category]==='read_write');
const feedCategories=['documents','blocks','folders','daily_notes','tasks','templates','collections','attachments','tags','styles'];
const hasFeed=(g:GrantMap)=>feedCategories.some(category=>grant(g,{category,action:'read'}));
export function allowedDocumentation(d:DocOperation,g:GrantMap,asyncEligible=false){
 if(!d.enabled||!['resource','metadata','deferred_resource_scope'].includes(d.availability))return false;
 if(![...d.requirements,...(d.extraRequirements??[])].every(r=>grant(g,r)))return false;
 if(d.scopeRule==='readable_feed')return hasFeed(g);
 if(d.scopeRule==='originating_receipt')return asyncEligible;
 return true;
}
function stripProperties(schema:Schema|undefined|null,names:Set<string>):Schema|undefined|null{
 if(!schema)return schema;
 const out=structuredClone(schema);
 function visit(s:any){
  if(!s||typeof s!=='object')return;
  if(s.properties){for(const k of names)delete s.properties[k];if(Array.isArray(s.required))s.required=s.required.filter((k:string)=>!names.has(k));}
  for(const value of Object.values(s))if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')visit(value);
 }
 visit(out);return out;
}
export function filterDocumentation(items:DocOperation[],g:GrantMap):DocOperation[]{
 const asyncEligible=items.some(d=>d.asyncEligible&&allowedDocumentation(d,g));
 const selected=items.filter(d=>allowedDocumentation(d,g,asyncEligible));
 const ids=new Set(selected.map(d=>d.operationId));
 return selected.map(original=>{
  const d=structuredClone(original);
  const canReadBack=(d.readbackRequirements??d.requirements.filter(r=>r.action==='write').map(r=>({...r,action:'read'}))).every(r=>grant(g,r));
  if(!canReadBack&&d.minimalResponseSchema){
   d.responseSchema=d.minimalResponseSchema;d.responseFields=undefined;
   // Do not keep a second full-read response schema in a scoped export.
   d.responses=undefined;
   d.rules=[...(d.rules??[]),'This key receives a minimal acknowledgment instead of protected resource content.'];
  }
  const denied=(mapping:Record<string,Requirement[]>|undefined)=>new Set(Object.entries(mapping??{}).filter(([,req])=>!req.every(r=>grant(g,r))).map(([name])=>name));
  const fields=denied(d.conditionalFields),queries=denied(d.conditionalQueries),body=denied(d.conditionalBodyFields);
  if(fields.size){d.responseSchema=stripProperties(d.responseSchema,fields);d.responses=undefined;d.responseFields=d.responseFields?.filter(x=>!fields.has(x));}
  if(d.queryParameters?.includes('type')&&d.querySchemas?.type){
   d.querySchemas.type={enum:['document',...(grant(g,{category:'daily_notes',action:'read'})?['dailyNote']:[]),...(grant(g,{category:'templates',action:'read'})?['template']:[])]};
 }
 if(queries.size){d.queryParameters=d.queryParameters?.filter(x=>!queries.has(x));for(const q of queries)if(d.querySchemas)delete d.querySchemas[q];}
  if(body.size){d.requestSchema=stripProperties(d.requestSchema,body);if(d.requestExample&&typeof d.requestExample==='object'){for(const key of body)delete (d.requestExample as any)[key];}d.requestExamples=d.requestExamples?.map(example=>{const copy=structuredClone(example);if(copy.body&&typeof copy.body==='object')for(const key of body)delete (copy.body as any)[key];return copy;});}
  // The verbatim internal planning chapter can mention ungranted paths; scoped
  // pages instead use the endpoint's approved summary and explicit behavior.
  d.description=d.summary;delete d.source;delete d.conditionalFields;delete d.conditionalQueries;delete d.conditionalBodyFields;
  d.related=d.related?.filter(id=>ids.has(id));
  return d;
 });
}
const err={type:'object',required:['error'],properties:{error:{type:'object',required:['code','message','requestId'],properties:{code:{type:'string'},message:{type:'string'},requestId:{type:'string'}}}}};
export function renderOpenAPI(items:DocOperation[],draft=false,baseURL?:string){
 const paths:Record<string,any>={},schemas:Record<string,any>={};
 for(const d of items){
  const responses:Record<string,any>=d.responses?structuredClone(d.responses):{};
  if(!Object.keys(responses).length){
   if(d.responseSchema)responses['200']={description:'Successful response (fields depend on grants and operation)',content:{'application/json':{schema:d.responseSchema}}};
   if(d.method==='POST'&&d.responseSchema)responses['201']={description:'Created when applicable',content:{'application/json':{schema:d.responseSchema}}};
   if(d.asyncEligible)responses['202']={description:'Accepted for asynchronous processing',content:{'application/json':{schema:{type:'object',required:['data'],properties:{data:{type:'object',required:['operationID','status'],properties:{operationID:{type:'string'},status:{const:'pending'}}}}}}}};
  }
  for(const status of new Set((d.errors??[]).map(e=>String(e.status)).concat('500')))responses[status]={description:(d.errors??[]).filter(e=>String(e.status)===status).map(e=>e.code).join(', ')||'Internal server error',content:{'application/json':{schema:err}}};
  if(draft)responses['503']={description:'Review contract; operation not available until release',content:{'application/json':{schema:err}}};
  const parameters:any[]=[...(d.pathParameters??[]).map(name=>({name,in:'path',required:true,schema:{type:'string',minLength:1,maxLength:256}})),...(d.queryParameters??[]).map(name=>({name,in:'query',required:name==='q'||name==='id'&&d.path==='/v1/ids/resolve',schema:d.querySchemas?.[name]??{type:'string'}}))];
  if(d.idempotencyKey&&d.idempotencyKey!=='not_applicable')parameters.push({name:'Idempotency-Key',in:'header',required:d.idempotencyKey==='required',schema:{type:'string',minLength:1,maxLength:128}});
  if(d.revisionHeader)parameters.push({name:'If-Match',in:'header',required:true,schema:{type:'string'},description:'Current saved-shortcut revision, optionally quoted.'});
  if(!['GET','HEAD'].includes(d.method)&&d.preferSupported!==false)parameters.push({name:'Prefer',in:'header',required:false,schema:{type:'string'},description:d.asyncEligible?'return=minimal, respond-async or both':'return=minimal'});
  const entry:any={operationId:d.operationId,summary:d.summary,description:[d.description??'',...(d.rules??[])].join('\n\n'),tags:[d.group],parameters,responses,'x-enabled':draft?false:d.enabled,'x-availability':d.availability,'x-permission-requirements':[...d.requirements,...(d.extraRequirements??[])],'x-revision-required':d.revisionRequired??false,'x-idempotency':d.idempotencyKey??'unknown','x-related-operations':d.related??[],'x-possible-error-codes':d.errors??[],'x-response-coverage':d.responseCoverage??'unverified'};
  if(d.requestSchema&&!['GET','HEAD'].includes(d.method)){
   const name='Request_'+d.operationId;
   // Zod's recursive schema references are local to the exported schema. Rebase
   // them when nesting that schema in an OpenAPI document.
   const schema=structuredClone(d.requestSchema);
   function rebase(v:any){
    if(!v||typeof v!=='object')return;
    if(typeof v.$ref==='string'&&v.$ref.startsWith('#'))v.$ref='#/components/schemas/'+name+v.$ref.slice(1);
    for(const child of Object.values(v))rebase(child);
   }
   rebase(schema);delete schema.$schema;schemas[name]=schema;
   const content:Record<string,any>={'application/json':{schema:{$ref:'#/components/schemas/'+name},...(d.requestExamples?.length?{examples:Object.fromEntries(d.requestExamples.map((e,i)=>['example'+(i+1),{summary:e.title,description:e.explanation,value:e.body}]))}:d.exampleValidated?{example:d.requestExample}:{})}};
   if(d.transport==='multipart')content['multipart/form-data']={schema:{type:'object',required:['file'],properties:{file:{type:'string',format:'binary'},documentID:{type:'string'},revision:{type:'string'}}}};
   entry.requestBody={required:!!d.requestSchema.required?.length||d.transport==='multipart'||!!d.requestSchema.anyOf?.length||!!d.requestSchema.oneOf?.length,content};
  }
  if(baseURL&&d.connectionScoped===false)entry.servers=[{url:new URL(baseURL).origin}];
  (paths[d.path]??={})[d.method.toLowerCase()]=entry;
 }
 return {openapi:'3.1.0',info:{title:'Penned API',version:draft?'0.0.1-draft':'1.0.0',description:draft?'Review contract. Do not execute.':'Enabled public contract. Every request independently enforces credentials, resource grants and domain rules.'},...(baseURL?{servers:[{url:baseURL}]}:{}),security:[{bearerAuth:[]}],components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer'}},schemas},paths};
}
export function renderPostman(items:DocOperation[],draft=false,baseURL?:string){
 const groups=new Map<string,any[]>();
 for(const d of items){
  const path=d.path.replace(/\{([^}]+)\}/g,(_m,key)=>'{{'+key+'}}');
  const header:any[]=[{key:'Accept',value:'application/json'}];
  if(d.requestSchema&&!['GET','HEAD'].includes(d.method))header.push({key:'Content-Type',value:'application/json'});
  if(d.idempotencyKey==='required'||d.transport==='multipart')header.push({key:'Idempotency-Key',value:'{{idempotencyKey}}'});
  const request:any={method:d.method,header,url:{raw:'{{baseUrl}}'+path+(d.path==='/v1/search'?'?q=example':d.path==='/v1/ids/resolve'?'?id={{id}}':''),host:['{{baseUrl}}'],path:path.split('/').filter(Boolean),query:(d.queryParameters??[]).map(key=>({key,value:key==='q'?'example':key==='id'?'{{id}}':'',disabled:!(key==='q'||key==='id'&&d.path==='/v1/ids/resolve')}))},description:[draft?'DRAFT — DO NOT SEND.':'Use current grant and authorized resource IDs.',d.summary,...(d.rules??[])].join('\n')};
  if(d.exampleValidated&&!['GET','HEAD'].includes(d.method))request.body={mode:'raw',raw:JSON.stringify(d.requestExample,null,2),options:{raw:{language:'json'}}};
  else if(!['GET','HEAD'].includes(d.method))request.description+='\nSupply a schema-validated request body before sending.';
  if(d.revisionHeader)request.header.push({key:'If-Match',value:'{{revision}}'});
  if(d.connectionScoped===false){request.url.raw=request.url.raw.replace('{{baseUrl}}','{{apiOrigin}}');request.url.host=['{{apiOrigin}}'];}
  const list=groups.get(d.group)??[];list.push({name:d.summary,request,response:[]});groups.set(d.group,list);
 }
 const params=[...new Set(items.flatMap(d=>[...(d.pathParameters??[]),...(d.path==='/v1/ids/resolve'?['id']:[])]))].sort();
 return {info:{name:'Penned API'+(draft?' — review only':''),schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},auth:{type:'bearer',bearer:[{key:'token',value:'{{apiKey}}',type:'string'}]},variable:[{key:'baseUrl',value:baseURL??'https://YOUR_API_HOST/connections/CONNECTION_ID'},{key:'apiOrigin',value:baseURL?new URL(baseURL).origin:'https://YOUR_API_HOST'},{key:'apiKey',value:''},{key:'idempotencyKey',value:''},{key:'revision',value:''},...params.map(key=>({key,value:''}))],item:[...groups].map(([name,item])=>({name,item}))};
}
export function renderMarkdown(items:DocOperation[],draft=false){
 const lines=['# Penned Connect',draft?'Review only — no endpoint is enabled.':'Key-scoped API reference. Current permissions and resource checks still apply.','Use HTTPS and a Space-bound Bearer API key. Never place credentials in URLs. Use IDs from authorized responses.'];
 for(const d of items){
  lines.push('## '+d.method+' '+d.path,d.summary,'Permissions: '+[...d.requirements,...(d.extraRequirements??[])].map(r=>r.category+': '+r.action).join(', '),'Availability: '+(draft?'review only':d.scopeRule??'resource scoped'),...(d.rules??[]),'Query parameters: '+(d.queryParameters??[]).join(', '),'Revision: '+(d.revisionRequired?'required':'see request schema and conditional rules'),'Idempotency: '+(d.idempotencyKey??'see operation'));
  if(d.requestSchema)lines.push('Request schema:\n'+JSON.stringify(d.requestSchema,null,2));
  if(d.responseSchema)lines.push('Response schema:\n'+JSON.stringify(d.responseSchema,null,2));
  if(d.exampleValidated)lines.push('Illustrative schema-validated body (replace placeholder IDs/revisions):\n'+JSON.stringify(d.requestExample,null,2));
  if(d.errors?.length)lines.push('Possible errors from this resource/service family (not exhaustive): '+d.errors.map(e=>e.status+' '+e.code).join(', '));
  if(d.responseCoverage==='unresolved'||d.responseCoverage==='partial')lines.push('Response coverage remains incomplete; do not infer missing fields.');
  if(d.related?.length)lines.push('Related operations: '+d.related.join(', '));
 }
 return lines.join('\n\n')+'\n';
}
