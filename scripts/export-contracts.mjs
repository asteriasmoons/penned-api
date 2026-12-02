import {writeFileSync,readFileSync,mkdirSync,existsSync,rmSync} from 'node:fs';
import {z} from 'zod';
import {handlers} from '../dist/api/handlers.js';
import {responseContract,enrichRules,querySchema} from '../dist/documentation-contract.js';
import {sampleSchema,renderExamples} from '../dist/documentation-examples.js';
import {renderOpenAPI,renderPostman,filterDocumentation} from '../dist/documentation-policy.js';
import {publishDocumentation,enrichSchema,publicationMarkdown,machineReferenceMarkdown,agentInstructions} from '../dist/documentation-publisher.js';
import {contentRecipes} from '../dist/documentation-human.js';
import {validateContent} from '../dist/resource-content.js';
import {operationStories} from '../dist/documentation-content.js';
import {sourceErrors} from './documentation-source.mjs';
import {automationDocumentation} from './documentation-automation.mjs';
import {renderWebsite} from '../dist/documentation-website.js';
import {documentationCSS,documentationJS} from '../dist/documentation-assets.js';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url),'utf8'));
const routes=read('../dist/api/routes.json'), blueprint=read('../dist/api/documentation-blueprint.json');
const policies=read('../dist/auth/policies.json'),byID=new Map(blueprint.operations.map(op=>[op.operationId,op]));
const unresolved=[];
const tracedErrors=sourceErrors(import.meta.url);
const contracts=routes.map(r=>{
 const d=handlers[r.operationId],mutation=!['GET','HEAD'].includes(r.method),op=byID.get(r.operationId),p=policies[r.operationId];
 const parameters=Object.fromEntries([...r.url.matchAll(/:([^/]+)/g)].map(m=>[m[1],{type:'string',minLength:1,maxLength:256}]));
 const base={operationId:r.operationId,method:r.method,path:r.url,availability:r.status,register:r.register,pathParameters:parameters};
 if(!op)return {...base,requestSchema:null,responseSchema:null};
 const query=[...new Set([...(mutation?[]:['fields']),...(d?.queries??[]),...(d?.list?['limit','offset','sort','order','createdFrom','createdTo','modifiedFrom','modifiedTo',...d.list]:[])])];
 let schema=null,example,exampleValidated=false;
 if(d){
  try{schema=z.toJSONSchema(d.schema,{io:'input',cycles:'ref',unrepresentable:'any'});}
  catch{unresolved.push({operationId:r.operationId,issue:'Request JSON Schema export failed'});}
  if(schema&&mutation){
   example=sampleSchema(schema);
   exampleValidated=d.schema.safeParse(example).success;
   if(!exampleValidated)unresolved.push({operationId:r.operationId,issue:'No validated illustrative body'});
  }
 }else if(r.handler!=='operationReceipt')unresolved.push({operationId:r.operationId,issue:'Missing handler'});
 const model={...op,enabled:r.register===true&&p.enabled===true,availability:p.availability,dependency:d?.dependency??r.dependency??null,transport:d?.transport??'json',requestSchema:mutation?schema:null,queryParameters:query,querySchemas:Object.fromEntries(query.map(name=>[name,querySchema(name)])),requestExample:example,exampleValidated,idempotencyKey:d?.requiredKey?'required':mutation?'optional':'not_applicable',asyncEligible:!!d?.async,revisionRequired:!!d?.schema.shape?.revision&&!d.schema.shape.revision.isOptional()};
 Object.assign(model,enrichRules(model),responseContract(model,d));
 model.errors=tracedErrors(model);
 if(operationStories[model.operationId]){model.summary=operationStories[model.operationId].title;model.description=operationStories[model.operationId].overview;}
 model.requestSchema=enrichSchema(model.requestSchema);model.responseSchema=enrichSchema(model.responseSchema);model.minimalResponseSchema=enrichSchema(model.minimalResponseSchema);
 for(const response of Object.values(model.responses??{}))for(const representation of Object.values(response.content??{}))representation.schema=enrichSchema(representation.schema);
 for(const [name,schema]of Object.entries(model.querySchemas??{})){if(name==='sort')schema.enum=[...new Set([...(d?.list??[]),'id','createdAt','updatedAt'])];if(name==='limit')schema.default=1000;if(name==='offset')schema.default=0;}
 model.requestExamples=[];
 if(d&&mutation&&schema){
  const add=(title,body,explanation)=>{if(d.schema.safeParse(body).success&&!model.requestExamples.some(e=>JSON.stringify(e.body)===JSON.stringify(body)))model.requestExamples.push({title,body,explanation});};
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
  if(model.requestExamples.length){model.requestExample=model.requestExamples.find(e=>e.title==='Practical request')?.body??model.requestExamples[0].body;model.exampleValidated=true;}
 }
 model.related=blueprint.operations.filter(other=>other.group===op.group&&other.operationId!==op.operationId).map(other=>other.operationId);
 if(model.responseCoverage!=='source_mapped')unresolved.push({operationId:r.operationId,issue:'Response schema '+model.responseCoverage});
 return {...base,dependency:model.dependency,transport:model.transport,requestSchema:schema,queryParameters:query,responseSchema:model.responseSchema,idempotencyKey:model.idempotencyKey,asyncEligible:model.asyncEligible,revisionRequired:model.revisionRequired,documentation:model};
});
writeFileSync(new URL('../dist/api/endpoint-contracts.json',import.meta.url),JSON.stringify({version:2,status:'generated_review_only',contracts},null,2)+'\n');
const items=contracts.flatMap(c=>c.documentation?[c.documentation]:[]).concat(await automationDocumentation(import.meta.url));
for(const model of items){if(operationStories[model.operationId]){model.summary=operationStories[model.operationId].title;model.description=operationStories[model.operationId].overview;}if(model.group==='Shortcuts')model.errors=tracedErrors(model);model.requestSchema=enrichSchema(model.requestSchema);model.responseSchema=enrichSchema(model.responseSchema);}
const dir=new URL('../dist/documentation/',import.meta.url);
// This directory contains generated publication artifacts only. Removing old
// output prevents deleted operations from surviving in stale static exports.
rmSync(dir,{recursive:true,force:true});mkdirSync(dir,{recursive:true});
const write=(name,value)=>writeFileSync(new URL(name,dir),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
write('catalog.json',{version:1,operations:items});
const permissionContract=read('../dist/auth/permissions.json'),editor=read('../dist/editor/registered-schema.json');
const enabled=filterDocumentation(items,Object.fromEntries(Object.keys(permissionContract.categories).map(k=>[k,'read_write'])));
const publication=publishDocumentation(enabled,permissionContract,editor);
for(const recipe of contentRecipes){
 if(!recipe.nodes.every(name=>editor.nodes[name])||!recipe.marks.every(name=>editor.marks[name]))continue;
 try{validateContent(recipe.example,false);}catch{publication.coverage.issues.push({path:'guides/editor#'+recipe.id,issue:'Practical content example is not accepted by the existing content validator'});}
}
publication.coverage.complete=publication.coverage.issues.length===0;
const actions=existsSync(new URL('../dist/automation/registry.json',import.meta.url))?read('../dist/automation/registry.json').actions.filter(a=>a.environments.includes('backend')&&a.availability!=='unavailable'):[];
write('openapi.json',renderOpenAPI(enabled));
mkdirSync(new URL('website/docs/',dir),{recursive:true});
write('website/docs/reference.css',documentationCSS);write('website/docs/site.js',documentationJS);write('website/docs/search-index.json',publication.search);
writeFileSync(new URL('website/docs/brand.png',dir),readFileSync(new URL('../dist/api/documentation-brand.png',import.meta.url)));
for(const page of publication.pages){
 const path='website/docs/'+(page.path?page.path+'/':'');mkdirSync(new URL(path,dir),{recursive:true});
 const html=renderWebsite(publication,page,enabled,{base:'/docs',apiBase:'https://YOUR_API_HOST/connections/CONNECTION_ID'});
 if(/(?:&quot;|\")\$(?:schema|defs|ref)(?:&quot;|\")\s*:/.test(html)||html.includes('Complete JSON Schema')||html.includes('Explore the schemas'))publication.coverage.issues.push({path:page.path,issue:'Machine definitions must not be rendered into the human website'});
 if((html.match(/<td\b/g)??[]).length!==(html.match(/class="cell-label"/g)??[]).length)publication.coverage.issues.push({path:page.path,issue:'A property cell is missing its responsive field label'});
 write(path+'index.html',html);
}
publication.coverage.complete=publication.coverage.issues.length===0;
write('coverage.json',publication.coverage);
write('coverage.md','# Documentation coverage\n\n'+JSON.stringify(publication.coverage,null,2)+'\n');
write('site.json',publication);
write('openapi.draft.json',renderOpenAPI(items,true));
write('postman.collection.json',renderPostman(enabled));
write('postman.draft.json',renderPostman(items,true));
write('review.json',{status:'review_only',operations:items.length,enabled:items.filter(x=>x.enabled).length,unresolved});
const groups=new Map();
for(const op of enabled){const arr=groups.get(op.group)??[];arr.push(op);groups.set(op.group,arr);}
mkdirSync(new URL('resources/',dir),{recursive:true});mkdirSync(new URL('ai/',dir),{recursive:true});
const index=['# Penned API',agentInstructions,'## Resource references'];
for(const [group,ops] of groups){
 const slug=group.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
 const md=publicationMarkdown({...publication,pages:publication.pages.filter(p=>p.group===group)});
 const examples=ops.map(op=>({operationId:op.operationId,examples:renderExamples(op)}));
 write('resources/'+slug+'.md',md+'\n## Examples\n\n'+examples.map(x=>'### '+x.operationId+'\n'+Object.entries(x.examples).map(([name,source])=>'#### '+name+'\n\n'+source).join('\n\n')).join('\n\n'));
 write('ai/'+slug+'.json',{status:'enabled_contract',instructions:agentInstructions,operations:ops,documentation:publication.pages.filter(p=>p.group===group)});
 index.push('- ['+group+'](resources/'+slug+'.md)');
}
write('llms.txt',index.join('\n')+'\n');
write('reference.md',publicationMarkdown(publication));
write('llms-full.txt',agentInstructions+'\n\n'+publicationMarkdown(publication)+'\n\n'+machineReferenceMarkdown(enabled,editor)+'\n\n'+enabled.map(op=>'## '+op.summary+' examples\n'+Object.entries(renderExamples(op)).map(([name,source])=>'### '+name+'\n```\n'+source+'\n```').join('\n\n')).join('\n\n'));
write('AGENT_INSTRUCTIONS.md',agentInstructions);
write('agent-contract.json',{version:2,instructions:agentInstructions,baseURL:'https://YOUR_API_HOST/connections/CONNECTION_ID',operations:enabled.map(op=>({...op,examples:renderExamples(op)})),actions,documentation:publication.pages,editor,openapi:renderOpenAPI(enabled)});
mkdirSync(new URL('guides/',dir),{recursive:true});
for(const page of publication.pages.filter(p=>['Learn','Guides','Resources','Tutorials','Workflows'].includes(p.category))){const path='guides/'+page.path;mkdirSync(new URL(path,dir),{recursive:true});write(path+'/index.md',publicationMarkdown({...publication,pages:[page]}));}
write('editor-schema.json',read('../dist/editor/registered-schema.json'));
console.log('Exported '+contracts.length+' endpoint contracts; '+items.length+' external reference entries; '+unresolved.length+' documentation review gaps');
console.log('Published '+publication.coverage.operations+' enabled operations, '+publication.coverage.pages+' pages; '+publication.coverage.issues.length+' coverage issues. See dist/documentation/coverage.json.');
if(!publication.coverage.complete)process.exitCode=1;
