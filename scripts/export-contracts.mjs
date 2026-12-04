import {writeFileSync,readFileSync,mkdirSync,readdirSync,rmSync} from 'node:fs';
import {z} from 'zod';
import {handlers} from '../dist/api/handlers.js';
import {responseContract,enrichRules,querySchema} from '../dist/documentation-contract.js';
import {sampleSchema} from '../dist/documentation-examples.js';
import {renderOpenAPI,renderPostman,filterDocumentation} from '../dist/documentation-policy.js';
import {publishDocumentation,enrichSchema,publicationMarkdown,pageMarkdown,agentInstructions} from '../dist/documentation-publisher.js';
import {contentRecipes} from '../dist/documentation-human.js';
import {publicContentGuide} from '../dist/documentation-human.js';
import {activityFor,authoredActivity,publicOperation,publicationIssues} from '../dist/documentation-public.js';
import {validateContent} from '../dist/resource-content.js';
import {decodePublicContent,contentTranslationCoverage} from '../dist/public-content.js';
import {operationStories} from '../dist/documentation-content.js';
import {sourceErrors} from './documentation-source.mjs';
import {automationDocumentation} from './documentation-automation.mjs';
import {renderWebsite} from '../dist/documentation-website.js';
import {documentationCSS,documentationJS} from '../dist/documentation-assets.js';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url),'utf8'));
const routes=read('../dist/api/routes.json'), blueprint=read('../dist/api/documentation-blueprint.json');
const policies=read('../dist/auth/policies.json'),byID=new Map(blueprint.operations.map(op=>[op.operationId,op]));
const unresolved=[],deferred=[];
const tracedErrors=sourceErrors(import.meta.url);
const contracts=routes.map(r=>{
 const review=[];
 const d=handlers[r.operationId],mutation=!['GET','HEAD'].includes(r.method),op=byID.get(r.operationId),p=policies[r.operationId];
 const parameters=Object.fromEntries([...r.url.matchAll(/:([^/]+)/g)].map(m=>[m[1],{type:'string',minLength:1,maxLength:256}]));
 const base={operationId:r.operationId,method:r.method,path:r.url,availability:r.status,register:r.register,pathParameters:parameters};
 if(!op)return {...base,requestSchema:null,responseSchema:null};
 const query=[...new Set([...(mutation?[]:['fields']),...(d?.queries??[]),...(d?.list?['limit','offset','sort','order','createdFrom','createdTo','modifiedFrom','modifiedTo',...d.list]:[])])];
 let schema=null,example,exampleValidated=false;
 if(d){
  try{schema=z.toJSONSchema(d.schema,{io:'input',cycles:'ref',unrepresentable:'any'});}
  catch{review.push('Request JSON Schema export failed');}
  if(schema&&mutation){
   example=sampleSchema(schema);
   exampleValidated=d.schema.safeParse(example).success;
  }
 }else if(r.handler!=='operationReceipt')review.push('Missing handler');
 const model={...op,enabled:r.register===true&&p.enabled===true,availability:p.availability,dependency:d?.dependency??r.dependency??null,transport:d?.transport??'json',requestSchema:mutation?schema:null,queryParameters:query,querySchemas:Object.fromEntries(query.map(name=>[name,querySchema(name)])),requestExample:example,exampleValidated,idempotencyKey:mutation?'optional':'not_applicable',asyncEligible:!!d?.async,revisionRequired:!!d?.schema.shape?.revision&&!d.schema.shape.revision.isOptional()};
 Object.assign(model,enrichRules(model),responseContract(model,d));
 model.errors=tracedErrors(model);
 if(operationStories[model.operationId]){model.summary=operationStories[model.operationId].title;model.description=operationStories[model.operationId].overview;}
 model.requestSchema=enrichSchema(model.requestSchema);model.responseSchema=enrichSchema(model.responseSchema);model.minimalResponseSchema=enrichSchema(model.minimalResponseSchema);
 for(const response of Object.values(model.responses??{}))for(const representation of Object.values(response.content??{}))representation.schema=enrichSchema(representation.schema);
 for(const [name,schema]of Object.entries(model.querySchemas??{})){if(name==='sort')schema.enum=[...new Set([...(d?.list??[]),'id','createdAt','updatedAt'])];if(name==='limit')schema.default=1000;if(name==='offset')schema.default=0;}
 model.requestExamples=[];
 if(d&&mutation&&schema){
  const add=(title,body,explanation)=>{if(d.schema.safeParse(body).success&&!model.requestExamples.some(e=>JSON.stringify(e.body)===JSON.stringify(body)))model.requestExamples.push({title,body,explanation});};
  if(model.enabled){
   const activity=authoredActivity(model.operationId);
   for(const lesson of [activity.first,...activity.options])if(lesson.body!==undefined)add(lesson.title,lesson.body,lesson.explanation);
  }
  const authoredExample=model.requestExamples[0];
  add('Minimal request',example,'The smallest validator-accepted body. Resource ownership and domain validation still require real authorized identities.');
  let typical=sampleSchema(schema,schema,'',0,true);
  // Choose meaningful, mutually compatible intent rather than enabling every flag.
  if(typical&&typeof typical==='object'){
   for(const name of ['permanent','cascade','allowClearing','restore','restoreReferences','existingBlockID','appendToID','appendRevision','recurrence'])delete typical[name];
   if(typical.config)typical.config={};
   for(const name of ['parentDocumentID','folderID','parentFolderID','parentID'])if(name in typical)typical[name]=null;
  }
  add('Practical request',typical,'An illustrative configured request. Replace placeholder IDs, revisions and values; optional properties are included only when they form a coherent intent.');
  if(model.operationId==='post_v1_documents')add('Document with body',{title:'Project notes',tipTapJSON:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Notes captured through the Penned API.'}]}]}},'Body content additionally requires blocks write. Omit destination IDs to create a root document.');
  for(const variant of schema.anyOf??schema.oneOf??[])add('Request variant: '+(variant.properties?.mode?.const??'alternative'),sampleSchema(variant,schema,'',0,true),'This is an alternative request shape, not extra properties to combine with other variants.');
  if(model.requestExamples.length){model.requestExample=authoredExample?.body??model.requestExamples.find(e=>e.title==='Practical request')?.body??model.requestExamples[0].body;model.exampleValidated=true;}
  if(!model.exampleValidated)review.push('No validated illustrative body');
 }
 model.related=blueprint.operations.filter(other=>other.group===op.group&&other.operationId!==op.operationId).map(other=>other.operationId);
 if(model.responseCoverage!=='source_mapped')review.push('Response schema '+model.responseCoverage);
 if(model.enabled)unresolved.push(...review.map(issue=>({operationId:r.operationId,issue})));
 else deferred.push({operationId:r.operationId,status:r.status,reason:model.dependency??'Disabled by the current route or authorization policy',review});
 return {...base,dependency:model.dependency,transport:model.transport,requestSchema:schema,queryParameters:query,responseSchema:model.responseSchema,idempotencyKey:model.idempotencyKey,asyncEligible:model.asyncEligible,revisionRequired:model.revisionRequired,documentation:model};
});
writeFileSync(new URL('../dist/api/endpoint-contracts.json',import.meta.url),JSON.stringify({version:2,status:'generated_review_only',contracts},null,2)+'\n');
const items=contracts.flatMap(c=>c.documentation?[c.documentation]:[]).concat(await automationDocumentation(import.meta.url));
for(const model of items){if(operationStories[model.operationId]){model.summary=operationStories[model.operationId].title;model.description=operationStories[model.operationId].overview;}if(model.group==='Shortcuts')model.errors=tracedErrors(model);model.requestSchema=enrichSchema(model.requestSchema);model.responseSchema=enrichSchema(model.responseSchema);}
const dir=new URL('../dist/documentation/',import.meta.url);
const privateDir=new URL('../dist/private-documentation/',import.meta.url);
mkdirSync(privateDir,{recursive:true});
writeFileSync(new URL('catalog.json',privateDir),JSON.stringify({version:1,operations:items},null,2)+'\n');
// This directory contains generated publication artifacts only. Removing old
// output prevents deleted operations from surviving in stale static exports.
rmSync(dir,{recursive:true,force:true});mkdirSync(dir,{recursive:true});
const write=(name,value)=>writeFileSync(new URL(name,dir),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
const permissionContract=read('../dist/auth/permissions.json'),editor=read('../dist/editor/registered-schema.json');
const enabled=filterDocumentation(items,Object.fromEntries(Object.keys(permissionContract.categories).map(k=>[k,'read_write'])));
const missingExampleParameters=enabled.flatMap(op=>{
 const activity=activityFor(op),parameters=[...op.path.matchAll(/\{([^}]+)\}/g)].map(match=>match[1]);
 return [activity.first,...activity.options].flatMap(lesson=>parameters.filter(name=>!lesson.parameters?.[name]).map(name=>op.operationId+' / '+lesson.title+': '+name));
});
if(missingExampleParameters.length)throw new Error('Author the missing example URL parameters:\n'+missingExampleParameters.join('\n'));
const publication=publishDocumentation(enabled,permissionContract,editor,{strictLinks:true});
const translationCoverage=contentTranslationCoverage();
for(const type of translationCoverage.unmapped)publication.coverage.issues.push({path:'guides/editor',issue:'An editor content type needs an explicit public mapping before publication: '+type});
writeFileSync(new URL('content-translation-coverage.json',privateDir),JSON.stringify(translationCoverage,null,2)+'\n');
for(const recipe of contentRecipes){
 try{validateContent(decodePublicContent(recipe.example.format,recipe.example.content),['create-rating','create-slider','create-singleSelect','create-multiSelect'].includes(recipe.id));}catch{publication.coverage.issues.push({path:'guides/editor#'+recipe.id,issue:'Public content example is not accepted by the content translation and document validation path'});}
}
for(const op of enabled){
 const activity=activityFor(op),original=authoredActivity(op.operationId),validator=handlers[op.operationId]?.schema;
 for(const lesson of [original.first,...original.options])if(validator&&lesson.body!==undefined&&!validator.safeParse(lesson.body).success)publication.coverage.issues.push({operation:op.operationId,issue:'Authored request not accepted: '+lesson.title});
 for(const field of original.queries)if(!op.queryParameters?.includes(field.name))publication.coverage.issues.push({operation:op.operationId,issue:'Authored query is not supported: '+field.name});
 for(const field of [...activity.inputs,...activity.queries])if(!field.description||/Your value|schema|discriminator|serialized|persistence/.test(field.description))publication.coverage.issues.push({operation:op.operationId,issue:'Review this field\'s practical explanation: '+field.name});
}
publication.coverage.complete=publication.coverage.issues.length===0;
const publicItems=enabled.map(publicOperation);
write('catalog.json',{version:3,operations:publicItems});
write('openapi.json',renderOpenAPI(enabled));
mkdirSync(new URL('website/docs/',dir),{recursive:true});
write('website/docs/reference.css',documentationCSS);write('website/docs/site.js',documentationJS);write('website/docs/search-index.json',publication.search);
writeFileSync(new URL('website/docs/brand.png',dir),readFileSync(new URL('../dist/api/documentation-brand.png',import.meta.url)));
for(const page of publication.pages){
 const path='website/docs/'+(page.path?page.path+'/':'');mkdirSync(new URL(path,dir),{recursive:true});
 const html=renderWebsite(publication,page,enabled,{base:'/docs',apiBase:'https://YOUR_API_HOST/connections/CONNECTION_ID'});
 for(const issue of publicationIssues(html,page.path))publication.coverage.issues.push({path:page.path,issue});
 write(path+'index.html',html);
}
publication.coverage.complete=publication.coverage.issues.length===0;
writeFileSync(new URL('site.json',privateDir),JSON.stringify(publication,null,2)+'\n');
writeFileSync(new URL('quality.json',privateDir),JSON.stringify(publication.coverage,null,2)+'\n');
write('site.json',{version:3,pages:publication.pages.filter(p=>!p.aliasOf),search:publication.search});
write('postman.collection.json',renderPostman(enabled));
writeFileSync(new URL('review.json',privateDir),JSON.stringify({operations:items.length,unresolved,deferred},null,2)+'\n');
const groups=new Map();
for(const op of enabled){const arr=groups.get(op.group)??[];arr.push(op);groups.set(op.group,arr);}
mkdirSync(new URL('resources/',dir),{recursive:true});mkdirSync(new URL('ai/',dir),{recursive:true});
const index=['# Penned API activities',agentInstructions,'## Guides and activities',...publication.pages.filter(p=>!p.aliasOf).map(p=>'- ['+p.title+'](/docs/'+p.path+') — '+p.summary)];
for(const [group,ops] of groups){
 const slug=group.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
 const md=publicationMarkdown({...publication,pages:publication.pages.filter(p=>p.group===group)});
 write('resources/'+slug+'.md',md);
 write('ai/'+slug+'.json',{version:3,instructions:agentInstructions,operations:ops.map(publicOperation),documentation:publication.pages.filter(p=>p.group===group&&!p.aliasOf)});
}
write('llms.txt',index.join('\n')+'\n');
write('reference.md',publicationMarkdown(publication));
write('llms-full.txt',agentInstructions+'\n\n'+publicationMarkdown(publication));
write('AGENT_INSTRUCTIONS.md',agentInstructions);
write('agent-contract.json',{version:3,instructions:agentInstructions,baseURL:'https://api.penned.im/connections/CONNECTION_ID',operations:publicItems,documentation:publication.pages.filter(p=>!p.aliasOf),contentExamples:publicContentGuide(),openapi:renderOpenAPI(enabled)});
mkdirSync(new URL('guides/',dir),{recursive:true});
for(const page of publication.pages.filter(p=>['Learn','Guides','Resources','Tutorials','Workflows'].includes(p.category))){const path='guides/'+page.path;mkdirSync(new URL(path,dir),{recursive:true});write(path+'/index.md',publicationMarkdown({...publication,pages:[page]}));}
// Preserve the legacy download filename/address, not its formerly private data.
write('editor-schema.json',publicContentGuide());
mkdirSync(new URL('examples/',dir),{recursive:true});
const createPage=publication.pages.find(p=>p.operationId==='post_v1_documents');
write('examples/create-document.md',pageMarkdown(createPage));
const reportTemplate=new URL('../docs/human-first-documentation.md',import.meta.url);
writeFileSync(new URL('../docs/human-first-implementation-report.md',import.meta.url),readFileSync(reportTemplate,'utf8').replace('<!-- GENERATED_CREATE_DOCUMENT_ARTICLE -->',pageMarkdown(createPage)));
const audit=(path)=>{for(const entry of readdirSync(path,{withFileTypes:true})){const child=new URL(entry.name+(entry.isDirectory()?'/':''),path);if(entry.isDirectory())audit(child);else if(/\.(json|md|txt|html|js|css)$/.test(entry.name)){const raw=readFileSync(child,'utf8');for(const issue of publicationIssues(entry.name.endsWith('.json')?JSON.parse(raw):raw,String(child)))publication.coverage.issues.push({issue});}}};
audit(dir);publication.coverage.complete=publication.coverage.issues.length===0;
writeFileSync(new URL('quality.json',privateDir),JSON.stringify(publication.coverage,null,2)+'\n');
writeFileSync(new URL('site.json',privateDir),JSON.stringify(publication,null,2)+'\n');
console.log('Exported '+contracts.length+' endpoint contracts; '+items.length+' external reference entries; '+unresolved.length+' documentation review gaps');
if(deferred.length)console.log('Deferred operations: '+deferred.length+' disabled and not published. Their dependencies and remaining review items are retained in dist/private-documentation/review.json.');
console.log('Authored activity and publication-boundary checks: '+publication.coverage.issues.length+' findings. Review dist/private-documentation/quality.json and the actual generated text; checks do not prove editorial quality.');
if(!publication.coverage.complete||unresolved.length)process.exitCode=1;
