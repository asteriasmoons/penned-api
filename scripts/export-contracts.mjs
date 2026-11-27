import {writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {z} from 'zod';
import {handlers} from '../dist/api/handlers.js';
import {responseContract,enrichRules,querySchema} from '../dist/documentation-contract.js';
import {sampleSchema,renderExamples} from '../dist/documentation-examples.js';
import {renderOpenAPI,renderPostman,renderMarkdown} from '../dist/documentation-policy.js';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url),'utf8'));
const routes=read('../dist/api/routes.json'), blueprint=read('../dist/api/documentation-blueprint.json');
const policies=read('../dist/auth/policies.json'),byID=new Map(blueprint.operations.map(op=>[op.operationId,op]));
const unresolved=[];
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
 model.related=blueprint.operations.filter(other=>other.group===op.group&&other.operationId!==op.operationId).map(other=>other.operationId);
 if(model.responseCoverage!=='source_mapped')unresolved.push({operationId:r.operationId,issue:'Response schema '+model.responseCoverage});
 return {...base,dependency:model.dependency,transport:model.transport,requestSchema:schema,queryParameters:query,responseSchema:model.responseSchema,idempotencyKey:model.idempotencyKey,asyncEligible:model.asyncEligible,revisionRequired:model.revisionRequired,documentation:model};
});
writeFileSync(new URL('../dist/api/endpoint-contracts.json',import.meta.url),JSON.stringify({version:2,status:'generated_review_only',contracts},null,2)+'\n');
const items=contracts.flatMap(c=>c.documentation?[c.documentation]:[]);
const dir=new URL('../dist/documentation/',import.meta.url);mkdirSync(dir,{recursive:true});
const write=(name,value)=>writeFileSync(new URL(name,dir),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
write('catalog.json',{version:1,operations:items});
write('openapi.draft.json',renderOpenAPI(items,true));
write('postman.collection.json',renderPostman(items,true));
write('review.json',{status:'review_only',operations:items.length,enabled:items.filter(x=>x.enabled).length,unresolved});
const groups=new Map();
for(const op of items){const arr=groups.get(op.group)??[];arr.push(op);groups.set(op.group,arr);}
mkdirSync(new URL('resources/',dir),{recursive:true});mkdirSync(new URL('ai/',dir),{recursive:true});
const index=['# Penned Connect','Review only. Do not execute.','## Resource references'];
for(const [group,ops] of groups){
 const slug=group.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
 const md=renderMarkdown(ops,true);
 const examples=ops.map(op=>({operationId:op.operationId,examples:renderExamples(op)}));
 write('resources/'+slug+'.md',md+'\n## Examples\n\n'+examples.map(x=>'### '+x.operationId+'\n'+Object.entries(x.examples).map(([name,source])=>'#### '+name+'\n\n'+source).join('\n\n')).join('\n\n'));
 write('ai/'+slug+'.json',{status:'review_only',operations:ops});
 index.push('- ['+group+'](resources/'+slug+'.md)');
}
write('llms.txt',index.join('\n')+'\n');
write('llms-full.txt',blueprint.agentInstructions+'\n\n'+renderMarkdown(items,true)+'\n\n'+items.map(op=>'## '+op.operationId+' examples\n'+Object.entries(renderExamples(op)).map(([name,source])=>'### '+name+'\n'+source).join('\n\n')).join('\n\n'));
write('AGENT_INSTRUCTIONS.md',blueprint.agentInstructions);
write('agent-contract.json',{status:'review_only',instructions:blueprint.agentInstructions,operations:items});
mkdirSync(new URL('guides/',dir),{recursive:true});
for(const [slug,guide] of Object.entries(blueprint.guides))write('guides/'+slug+'.md','# '+guide.title+'\n\n'+guide.body+'\n');
write('editor-schema.json',read('../dist/editor/registered-schema.json'));
console.log('Exported '+contracts.length+' endpoint contracts; '+items.length+' external reference entries; '+unresolved.length+' documentation review gaps');
