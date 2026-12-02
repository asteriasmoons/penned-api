import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';

// Penned shortcut HTTP contracts are registered outside api/routes.json.
// Derive their model structures from the actual native/server shared interfaces.
export async function automationDocumentation(root){
 const file=new URL('../src/automation/types.ts',root);
 if(!existsSync(file))return [];
 const source=ts.createSourceFile(file.pathname,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
 const declarations=new Map(source.statements.filter(n=>ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n)).map(n=>[n.name.text,n]));
 const defs={};
 function schema(node){
  if(!node)return {};
  if(node.kind===ts.SyntaxKind.StringKeyword)return {type:'string'};
  if(node.kind===ts.SyntaxKind.NumberKeyword)return {type:'number'};
  if(node.kind===ts.SyntaxKind.BooleanKeyword)return {type:'boolean'};
  if(ts.isLiteralTypeNode(node)){const v=node.literal;return v.kind===ts.SyntaxKind.NullKeyword?{type:'null'}:{const:ts.isNumericLiteral(v)?Number(v.text):v.kind===ts.SyntaxKind.TrueKeyword?true:v.kind===ts.SyntaxKind.FalseKeyword?false:v.text};}
  if(ts.isArrayTypeNode(node))return {type:'array',items:schema(node.elementType)};
  if(ts.isUnionTypeNode(node))return {anyOf:node.types.map(schema)};
  if(ts.isTypeLiteralNode(node)||ts.isInterfaceDeclaration(node)){
   const properties={},required=[];let additionalProperties=true;
   for(const member of node.members){
    if(ts.isIndexSignatureDeclaration(member)){additionalProperties=schema(member.type);continue;}
    if(!ts.isPropertySignature(member))continue;
    const name=member.name.getText(source);properties[name]=schema(member.type);if(!member.questionToken)required.push(name);
   }
   return {type:'object',properties,required,additionalProperties};
  }
  if(ts.isTypeReferenceNode(node)){
   const name=node.typeName.getText(source);
   if(name==='Record')return {type:'object',additionalProperties:schema(node.typeArguments?.[1])};
   if(declarations.has(name)){if(!Object.hasOwn(defs,name)){defs[name]={};const d=declarations.get(name);defs[name]=schema(ts.isInterfaceDeclaration(d)?d:d.type);}return {$ref:'#/$defs/'+name};}
  }
  return {};
 }
 const model=name=>{const result=schema(declarations.get(name));return {...result,$defs:structuredClone(defs)};};
 const shortcut=model('Shortcut'),parameter=model('Parameter'),execution=model('ExecutionResult');
 const requestShortcut=structuredClone(shortcut);
 requestShortcut.required=requestShortcut.required.filter(name=>!['createdAt','updatedAt','revision','folderID'].includes(name));
 function domainConstraints(s){
  if(!s||typeof s!=='object')return;
  if(s.properties?.retry?.properties){Object.assign(s.properties.retry.properties.attempts,{type:'integer',minimum:1,maximum:3});Object.assign(s.properties.retry.properties.delayMS,{type:'integer',minimum:0,maximum:60000});}
  if(s.properties?.schemaVersion||s.properties?.actionID||s.properties?.required!==undefined)for(const name of ['id','spaceID'])if(s.properties[name])Object.assign(s.properties[name],{type:'string',minLength:1,maxLength:256,description:'Valid nonempty identity, at most 256 characters; control characters and prototype-related names are rejected by the existing validator.'});
  for(const value of Object.values(s))if(Array.isArray(value))value.forEach(domainConstraints);else if(value&&typeof value==='object')domainConstraints(value);
 }
 [shortcut,requestShortcut,parameter,execution].forEach(domainConstraints);
 const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
 const text={type:'string'},json={};
 const minimal=object({id:text,revision:text,spaceID:text});
 const definitions=[
  ['GET','/shortcuts','read',null,object({data:{type:'array',items:shortcut},nextCursor:{anyOf:[text,{type:'null'}]}})],
  ['POST','/shortcuts','write',requestShortcut,{anyOf:[shortcut,minimal]}],
  ['GET','/shortcuts/{id}','read',null,shortcut],
  ['PATCH','/shortcuts/{id}','write',requestShortcut,{anyOf:[shortcut,minimal]}],
  ['DELETE','/shortcuts/{id}','write',null,object({id:text,deleted:{type:'boolean'}})],
  ['POST','/shortcuts/{id}/duplicate','write',object({}),{anyOf:[shortcut,minimal]}],
  ['GET','/shortcuts/{id}/inputs','read',null,{type:'array',items:parameter}],
  ['GET','/shortcuts/{id}/outputs','read',null,{type:'array',items:parameter}],
  ['GET','/shortcuts/{id}/compatibility','read',null,object({compatible:{type:'boolean'},issues:{type:'array',items:object({stepID:text,actionID:text,code:text})}})],
  ['POST','/shortcuts/{id}/execute','write',object({inputs:{type:'object',additionalProperties:json}}),execution],
  ['GET','/shortcut-executions/{id}','read',null,object({id:text,shortcutID:text,state:text,result:json,cancelRequested:{type:'boolean'},createdAt:text,updatedAt:text})],
  ['GET','/shortcut-executions/{id}/results','read',null,object({id:text,shortcutID:text,state:text,result:json,cancelRequested:{type:'boolean'},createdAt:text,updatedAt:text})],
  ['POST','/shortcut-executions/{id}/cancel','write',object({}),object({id:text,cancelRequested:{type:'boolean'}})]
 ];
 const service=ts.createSourceFile('service.ts',readFileSync(new URL('../src/automation/service.ts',root),'utf8'),ts.ScriptTarget.Latest,true);
 let routeArray;
 function findRoutes(n){if(ts.isVariableDeclaration(n)&&n.name.getText(service)==='routes')routeArray=ts.isAsExpression(n.initializer)?n.initializer.expression:n.initializer;ts.forEachChild(n,findRoutes);}
 findRoutes(service);
 const actual=(routeArray?.elements??[]).map(n=>n.elements.slice(0,2).map(v=>v.text).join(' ')).sort();
 const documented=definitions.map(([method,path])=>method+' '+path.replace(/\{([^}]+)\}/g,':$1')).sort();
 if(JSON.stringify(actual)!==JSON.stringify(documented))throw new Error('Shortcut route coverage changed. Update canonical documentation-automation.mjs for the actual registered HTTP operations.');
 const registry=JSON.parse(readFileSync(new URL('../dist/automation/registry.json',root),'utf8'));
 const {validateShortcut}=await import(new URL('../dist/automation/runtime.js',root));
 const example={id:'YOUR_NEW_SHORTCUT_ID',schemaVersion:1,spaceID:'YOUR_CONNECTED_SPACE_ID',name:'My integration shortcut',description:'A saved Penned automation',type:'standard',appearance:{},folderID:null,tags:[],favorite:false,inputs:[],outputs:[],outputBindings:{},steps:[],settings:{allowsExternalExecution:false},createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',revision:'1'};
 validateShortcut(example,registry);
 const practical={...structuredClone(example),name:'Return a greeting',outputs:[{id:'greeting',type:'text',required:true}],outputBindings:{greeting:{$source:'output',stepID:'greeting',output:'result'}},steps:[{id:'greeting',actionID:'text.create',version:1,parameters:{text:'Hello from Penned'}}],settings:{allowsExternalExecution:true}};
 validateShortcut(practical,registry);
 const result=definitions.map(([method,path,action,requestSchema,response])=>{
  const operationId=method.toLowerCase()+'_v1'+path.replace(/\//g,'_').replace(/-/g,'_').replace(/[{}]/g,'');
  const execute=path.endsWith('/execute'),list=path==='/shortcuts'&&method==='GET';
  return {operationId,method,path:'/v1'+path,group:'Shortcuts',summary:operationId,enabled:true,availability:'resource',requirements:[{category:'shortcuts',action}],extraRequirements:path.endsWith('/duplicate')?[{category:'shortcuts',action:'read'}]:[],pathParameters:path.includes('{id}')?['id']:[],queryParameters:list?['query','type','favorite','folderID','cursor','limit']:[],querySchemas:list?{query:{type:'string'},type:{enum:['standard','helper']},favorite:{enum:['true','false']},folderID:text,cursor:text,limit:{type:'integer',minimum:1,maximum:100,default:50}}:{},requestSchema,responseSchema:object({data:response}),minimalResponseSchema:['POST','PATCH'].includes(method)&&!execute?object({data:minimal}):undefined,responseCoverage:'source_mapped',idempotencyKey:execute?'required':'not_applicable',transport:'json',revisionRequired:false,revisionHeader:['PATCH','DELETE'].includes(method),preferSupported:false,connectionScoped:false,playgroundSupported:false,exampleValidated:method!=='GET',requestExample:requestSchema===shortcut?example:execute?{inputs:{}}:{},requestExamples:method==='GET'?[]:[{title:'Practical request',body:requestSchema===shortcut?example:execute?{inputs:{}}:{},explanation:requestSchema===shortcut?'A validator-checked empty sequence. Replace its identity and Space, then add actions using the existing action registry; this example deliberately authorizes no external execution.':execute?'Match these input names and values to the shortcut\'s declared inputs. Execution must already be explicitly allowed on the saved shortcut.':'No JSON content properties are required.'}],rules:['This implemented Penned Shortcut HTTP API uses the API origin plus /v1, not the connection-prefixed route alias. The key still binds the request to one Space.','PATCH and DELETE use If-Match with the current saved-shortcut revision; this differs from document JSON revision fields.','External execution must be explicitly allowed by the saved shortcut. Actions independently enforce resource permissions; native-only or foreground-only actions cannot silently run on the backend.','Execution results and stored history are not identical: stored outputs can be redacted or absent according to the existing history policy.'],errors:[{status:401,code:'invalid_key'},{status:403,code:'insufficient_permission'},{status:429,code:'rate_limit_exceeded'},{status:500,code:'internal_error'}],related:[]};
 });
 for(const op of result){
  op.responseSchema.$defs=structuredClone(defs);
  op.responses={'200':{description:'Authorized shortcut-service result. Inspect execution state for runtime success or failure.',content:{'application/json':{schema:op.responseSchema}}}};
  if(op.requestSchema===requestShortcut){op.requestExamples[0].body=example;op.requestExamples[0].explanation='A validator-checked complete empty sequence. The service assigns stored timestamps and revision; use a valid fresh identity and your actual Space.';op.requestExamples[0].title='Minimal request';op.requestExamples.push({title:'Return a greeting',body:practical,explanation:'A validator-checked real sequence using the existing text.create action and a previous-step output binding. It explicitly allows external execution, returns greeting, and changes no document content. Replace its shortcut and Space identities.'});op.requestExample=practical;}
  if(!['post_v1_shortcuts','patch_v1_shortcuts_id','post_v1_shortcuts_id_duplicate'].includes(op.operationId))delete op.minimalResponseSchema;
 }
 return result;
}
