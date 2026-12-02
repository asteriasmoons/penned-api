import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Follow source declarations rather than assigning every resource-family error
// to every endpoint. Dynamic downstream adapters are explicitly included below.
export function sourceErrors(root){
 const config=ts.readConfigFile(new URL('../tsconfig.json',root).pathname,ts.sys.readFile);
 const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,fileURLToPath(new URL('../',root)));
 const program=ts.createProgram(parsed.fileNames,parsed.options),checker=program.getTypeChecker();
 const files=program.getSourceFiles().filter(f=>f.fileName.includes('/src/')&&!f.fileName.includes('/node_modules/'));
 const handlers=files.find(f=>f.fileName.endsWith('/api/handlers.ts'));
 let definitions;
 function find(node){if(ts.isVariableDeclaration(node)&&node.name.getText()==='handlers')definitions=node.initializer;ts.forEachChild(node,find);}
 find(handlers);
 const rootNodes=(filename,names)=>files.filter(f=>f.fileName.endsWith(filename)).flatMap(f=>f.statements.flatMap(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text)?[n]:[]));
 const common=rootNodes('/api/routes.ts',['dispatchRegisteredOperation']).concat(rootNodes('/connection-usage.ts',['admitRequest']),rootNodes('/auth/authorization.ts',['authorize']));
 function collect(nodes){
  const found=new Map(),seen=new Set();
  function visit(node){
   if(!node||seen.has(node))return;seen.add(node);
   if(ts.isNewExpression(node)&&node.expression.getText()==='AccessError'){
    const [status,code]=node.arguments??[];
    if(status&&code&&ts.isNumericLiteral(status)&&ts.isStringLiteral(code))found.set(status.text+':'+code.text,{status:Number(status.text),code:code.text});
    return;
   }
   if((ts.isCallExpression(node)&&node.expression.getText()==='fail')||(ts.isNewExpression(node)&&node.expression.getText()==='ActionError')){
    const code=node.arguments?.[0];if(code&&ts.isStringLiteral(code)){const value=code.text,status=value.includes('not_found')?404:value.includes('revision')||value.includes('conflict')||value.includes('submitted')?409:value.includes('denied')||value.includes('unavailable')?403:422;found.set(status+':'+value,{status,code:value});}return;
   }
   if(ts.isIdentifier(node)&&node.text!=='handlers'){
    let symbol=checker.getSymbolAtLocation(node);
    if(symbol?.flags&ts.SymbolFlags.Alias)symbol=checker.getAliasedSymbol(symbol);
    for(const declaration of symbol?.declarations??[]){
     if(!files.includes(declaration.getSourceFile()))continue;
     if(ts.isFunctionDeclaration(declaration))visit(declaration.body);
     if(ts.isMethodDeclaration(declaration))visit(declaration.body);
     if(ts.isVariableDeclaration(declaration)&&declaration.name.getText()!=='handlers')visit(declaration.initializer);
    }
   }
   ts.forEachChild(node,visit);
  }
  nodes.forEach(visit);return [...found.values()].sort((a,b)=>a.status-b.status||a.code.localeCompare(b.code));
 }
 const commonErrors=collect(common);
 const identityErrors=collect(rootNodes('/connection-usage.ts',['admitRequest']).concat(rootNodes('/auth/authorization.ts',['authorize'])));
 let shortcutRoutes;
 const shortcutSource=files.find(f=>f.fileName.endsWith('/automation/service.ts'));
 if(shortcutSource){const find=n=>{if(ts.isVariableDeclaration(n)&&n.name.getText()==='routes')shortcutRoutes=ts.isAsExpression(n.initializer)?n.initializer.expression:n.initializer;ts.forEachChild(n,find);};find(shortcutSource);}
 return op=>{
  const declaration=op.group==='Shortcuts'?shortcutRoutes?.elements.find(n=>n.elements?.[0]?.text===op.method&&'/v1'+n.elements?.[1]?.text.replace(/:([^/]+)/g,'{$1}')===op.path):definitions?.properties.find(n=>n.name?.getText()===op.operationId);
  const adapters=op.transport==='multipart'||op.transport==='binary'||op.asyncEligible||op.operationId==='put_v1_daily_notes_date'||op.operationId==='post_v1_styles_id_apply'?rootNodes('/attachment-service.ts',['attachmentServices']):[];
  const errors=collect([declaration,...adapters]);
  const map=new Map([...(op.group==='Shortcuts'?identityErrors:commonErrors),...errors].map(e=>[e.status+':'+e.code,e]));
  map.set('500:internal_error',{status:500,code:'internal_error'});
  return [...map.values()].filter(e=>!['idempotency_key_required','invalid_idempotency_key','invalid_prefer','async_not_supported'].includes(e.code)||!['GET','HEAD'].includes(op.method)).sort((a,b)=>a.status-b.status||a.code.localeCompare(b.code));
 };
}
