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

// Export compatibility names now publish only the intentionally authored public
// reference. The full source models remain private inputs, never fallbacks.
export {publicOpenAPI as renderPublicOpenAPI,publicPostman as renderPublicPostman} from './documentation-public.js';
import {publicOpenAPI,publicPostman} from './documentation-public.js';
import {publishDocumentation,publicationMarkdown} from './documentation-publisher.js';
export function renderOpenAPI(items:DocOperation[],_draft=false,baseURL?:string){return publicOpenAPI(items,baseURL);}
export function renderPostman(items:DocOperation[],_draft=false,baseURL?:string){return publicPostman(items,baseURL);}
export function renderMarkdown(items:DocOperation[],_draft=false){return publicationMarkdown(publishDocumentation(items));}
