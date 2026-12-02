import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {z} from 'zod';
import {transaction} from './database.js';
import {requireAccount} from './account-service.js';
import {AccessError,authorizeJobKey} from './auth/authorization.js';
import {dispatchRegisteredOperation,sendOperationResult} from './api/routes.js';
import {admitDocumentationKey,finishRequest} from './connection-usage.js';
import type {DownstreamServices} from './api/downstream.js';
import {playgroundOperation,parsePlaygroundTarget,validatePlaygroundOrigin} from './documentation-playground-policy.js';
import {parse} from './api/behavior.js';
import {documentationOrigin,documentationContextPath,issueDocsLaunch,redeemDocsLaunch,browserDocsScope,connectionDocsScope,keyDocsScope,type DocsScope} from './documentation-service.js';
import {filterDocumentation,renderOpenAPI,renderPostman,type DocOperation} from './documentation-policy.js';
import {renderExamples} from './documentation-examples.js';
import {publishDocumentation,publicationMarkdown,machineReferenceMarkdown,agentInstructions,type Publication} from './documentation-publisher.js';
import {renderWebsite,type WebsiteContext} from './documentation-website.js';
import {documentationCSS,documentationJS} from './documentation-assets.js';
const id=z.string().min(1).max(256);
const formats=z.enum(['openapi','postman','markdown','llms','llms-full','agent','editor']);
const browserCookie=(r:FastifyRequest)=>/(?:^|;\s*)__Secure-penned_docs=([A-Za-z0-9_-]{43})(?:;|$)/.exec(r.headers.cookie??'')?.[1];
const cookie=(browser:string,path:string)=>'__Secure-penned_docs='+browser+'; Path='+path+'; Max-Age=34560000; Secure; HttpOnly; SameSite=Strict';
const protections=(r:FastifyReply)=>r.header('Cache-Control','private, no-store, max-age=0').header('Referrer-Policy','no-referrer').header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
type ContextRoute={base:string;path:string;connectionID?:string;keyID?:string;viewID?:string};
function contextRoute(url:string):ContextRoute{
 const path=new URL(url,'https://docs.invalid').pathname;
 const stable=/^\/docs\/connections\/([^/]+)\/keys\/([^/]+)(?:\/(.*))?$/.exec(path);
 if(stable){const connectionID=parse(id,decodeURIComponent(stable[1])),keyID=parse(id,decodeURIComponent(stable[2]));return {base:documentationContextPath(connectionID,keyID),path:stable[3]??'',connectionID,keyID};}
 const legacy=/^\/docs\/view\/([0-9a-f-]{36})(?:\/(.*))?$/i.exec(path);
 return legacy?{base:'/docs/view/'+legacy[1],path:legacy[2]??'',viewID:legacy[1]}:{base:'/docs',path:path.replace(/^\/docs\/?/,'')};
}
export function registerDocumentationRoutes(app:FastifyInstance,services?:DownstreamServices,runTransaction:typeof transaction=transaction){
 if(process.env.CONNECT_DOCS_ENABLED!=='true')return;
 const origin=documentationOrigin(),apiURL=new URL(process.env.CONNECT_API_ORIGIN||origin),apiOrigin=apiURL.origin;
 if(apiURL.protocol!=='https:'||apiURL.username||apiURL.password||apiURL.search||apiURL.hash||apiURL.pathname!=='/')throw new Error('Invalid Connect API origin');
 const playgroundEnabled=process.env.CONNECT_PLAYGROUND_ENABLED==='true';
 const read=(path:string)=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
 const catalog=read('./documentation/catalog.json').operations as DocOperation[],editor=read('./editor/registered-schema.json'),permissions=read('./auth/permissions.json');
 const actions:any[]=catalog.some(op=>op.group==='Shortcuts')?read('./automation/registry.json').actions.filter((a:any)=>a.environments.includes('backend')&&a.availability!=='unavailable'):[];
 const general=read('./documentation/site.json') as Publication;
 if(!general.coverage.complete)throw new Error('Documentation coverage incomplete; regenerate before publishing');
 const scoped=(grants:Record<string,string>)=>filterDocumentation(catalog,grants);
 const publicItems=scoped(Object.fromEntries(Object.keys(permissions.categories).map(k=>[k,'read_write'])));
 const publications=new Map<string,Publication>();
 const searchPayloads=new WeakMap<Publication,Buffer>();
 const publicationFor=(items:DocOperation[],grants:Record<string,string>)=>{
  const key=JSON.stringify(Object.entries(grants).sort());let publication=publications.get(key);
  if(!publication){publication=publishDocumentation(items,permissions,grants.blocks?editor:{});if(publications.size>=32)publications.delete(publications.keys().next().value!);publications.set(key,publication);}return publication;
 };
 const scopeFor=(req:FastifyRequest,c:ContextRoute,lock=true)=>runTransaction(db=>c.viewID?browserDocsScope(db,c.viewID,browserCookie(req),lock):connectionDocsScope(db,c.connectionID!,c.keyID!,browserCookie(req),lock));
 const context=(c:ContextRoute,scope?:DocsScope):WebsiteContext=>({base:c.base,apiBase:scope?apiOrigin+'/connections/'+encodeURIComponent(scope.connectionID):apiOrigin+'/connections/CONNECTION_ID',...(scope?{connectionName:scope.connectionName,keyName:scope.keyName,spaceName:scope.spaceName,permissions:scope.permissions,playgroundBase:playgroundEnabled&&scope.executionEnabled?c.base:undefined}:{recovery:!!(c.viewID||c.connectionID)})});
 const bundle=(items:DocOperation[],publication:Publication,baseURL?:string,grants?:Record<string,string>)=>({version:2,instructions:agentInstructions,baseURL:baseURL??apiOrigin+'/connections/CONNECTION_ID',...(grants?{permissions:grants}:{}),operations:items.map(op=>({...op,examples:renderExamples(op)})),...(items.some(op=>op.group==='Shortcuts')?{actions:actions.filter(a=>!a.apiBinding||items.some(op=>op.operationId===a.apiBinding.operationID))}:{}),documentation:publication.pages,openapi:renderOpenAPI(items,false,baseURL),...(!grants||grants.blocks?{editor}:{})});
 const output=(reply:FastifyReply,format:z.infer<typeof formats>,items:DocOperation[],publication:Publication,grants?:Record<string,string>,apiBase?:string,docsBase='/docs')=>{
  protections(reply);reply.header('Content-Disposition','attachment; filename="penned-api-'+format+(format==='markdown'?'.md':['openapi','postman','agent','editor'].includes(format)?'.json':'.txt')+'"');
  if(format==='openapi')return reply.type('application/json').send(renderOpenAPI(items,false,apiBase));
  if(format==='postman')return reply.type('application/json').send(renderPostman(items,false,apiBase));
  if(format==='agent')return reply.type('application/json').send(bundle(items,publication,apiBase,grants));
  if(format==='editor'){if(grants&&!['read','write','read_write'].includes(grants.blocks??''))throw new AccessError(403,'insufficient_permission');return reply.type('application/json').send(editor);}
  if(format==='llms')return reply.type('text/plain; charset=utf-8').send('# Penned API\n\n'+agentInstructions+'\n\n'+publication.pages.map(p=>'- ['+p.title+']('+origin+docsBase+(p.path?'/'+p.path:'')+') — '+p.summary).join('\n')+'\n');
  const markdown=publicationMarkdown(publication).replaceAll('](/docs',']('+origin+docsBase);
  const examples=items.map(op=>'## '+op.summary+'\n\n'+Object.entries(renderExamples(op)).map(([name,code])=>'### '+name+'\n\n```\n'+code+'\n```').join('\n\n')).join('\n\n');
  const machine=format==='llms-full'?'\n\n'+machineReferenceMarkdown(items,!grants||grants.blocks?editor:undefined):'';
  return reply.type(format==='markdown'?'text/markdown; charset=utf-8':'text/plain; charset=utf-8').send(agentInstructions+'\n\n'+(apiBase?'Connection base URL: '+apiBase+'\n\n':'')+markdown+machine+'\n\n'+examples);
 };
 app.addHook('onSend',async(req,reply,payload)=>{if(req.url==='/docs'||req.url.startsWith('/docs/')||req.url.includes('/docs-launch'))protections(reply);return payload;});
 app.post('/internal/connections/:connectionID/keys/:keyID/docs-launch',async req=>{const p=parse(z.object({connectionID:id,keyID:id}),req.params);return runTransaction(async db=>issueDocsLaunch(db,await requireAccount(db,req.headers.authorization),p.connectionID,p.keyID,playgroundEnabled));});
 app.get('/internal/connections/:connectionID/keys/:keyID/ai-bundle',async(req,reply)=>{
  const p=parse(z.object({connectionID:id,keyID:id}),req.params);
  const grants=await runTransaction(async db=>{
   const account=await requireAccount(db,req.headers.authorization);
   const row=(await db.query('SELECT k.permissions FROM api_keys k JOIN api_connections c ON c.id=k.connection_id JOIN spaces s ON s.id=c."spaceID" JOIN libraries l ON l.id=s."libraryID" WHERE k.id=$1 AND c.id=$2 AND l.id=$3 AND l."ownerKey"=$4 AND c."ownerKey"=$4 AND k.revoked_at IS NULL AND c.revoked_at IS NULL AND NOT s."isArchived" FOR SHARE OF k,c,s,l',[p.keyID,p.connectionID,account.libraryID,account.ownerKey])).rows[0];
   if(!row)throw new AccessError(404,'key_not_found');return row.permissions as Record<string,string>;
  });
  const items=scoped(grants);protections(reply);return reply.send(bundle(items,publicationFor(items,grants),apiOrigin+'/connections/'+encodeURIComponent(p.connectionID),grants));
 });
 app.get('/docs/reference.css',(_req,reply)=>reply.type('text/css; charset=utf-8').send(documentationCSS));
 app.get('/docs/site.js',(_req,reply)=>reply.type('application/javascript; charset=utf-8').send(documentationJS));
 app.get('/docs/brand.png',(_req,reply)=>reply.type('image/png').send(readFileSync(new URL('./api/documentation-brand.png',import.meta.url))));
 app.get('/docs/start',(_req,reply)=>reply.type('text/html; charset=utf-8').send(renderWebsite(general,{path:'start',title:'Opening your documentation',summary:'Restoring your secure connection context. General documentation is always available.',category:'Connection',sections:[{id:'recovery',title:'Keep reading while you connect',body:'[Documentation home](/docs) · [Getting started](/docs/getting-started)\n\nIf this one-time handoff is no longer usable, reopen Docs in Penned to restore private context. Your documentation bookmarks remain available.'}]},publicItems,{base:'/docs',apiBase:apiOrigin+'/connections/CONNECTION_ID'}).replace('</head>','<script src="/docs/start.js" defer></script></head>')));
 app.get('/docs/start.js',(_req,reply)=>reply.type('application/javascript; charset=utf-8').send("const ticket=location.hash.slice(1);history.replaceState(null,'','/docs/start');(async()=>{try{if(!/^[A-Za-z0-9_-]{43}$/.test(ticket))throw Error();const r=await fetch('/docs/exchange',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})});if(!r.ok)throw Error();const j=await r.json();if(!/^\\/docs\\/connections\\/[^/]+\\/keys\\/[^/]+$/.test(j.path))throw Error();location.replace(j.path);}catch{document.querySelector('.lead').textContent='Private connection access could not be restored. Open Docs in Penned again, or continue reading the permanent public documentation below.';}})();"));
 app.post('/docs/exchange',async(req,reply)=>{
  if(req.headers.origin!==origin)throw new AccessError(403,'invalid_documentation_origin');
  const b=parse(z.object({ticket:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict(),req.body),result=await runTransaction(db=>redeemDocsLaunch(db,b.ticket)),path=documentationContextPath(result.connectionID,result.keyID);
  return reply.header('Set-Cookie',cookie(result.browser,path)).send({path});
 });
 app.get('/docs/key-contract',async(req,reply)=>{
  const q=parse(z.object({format:formats.default('openapi')}).strict(),req.query),scope=await runTransaction(db=>keyDocsScope(db,req.headers.authorization)),items=scoped(scope.permissions);
  return output(reply,q.format,items,publicationFor(items,scope.permissions),scope.permissions,apiOrigin+'/connections/'+encodeURIComponent(scope.connectionID));
 });
 if(playgroundEnabled){
  const admissions=new WeakMap<FastifyRequest,Awaited<ReturnType<typeof admitDocumentationKey>>>();
  app.get('/docs/playground.js',(_req,reply)=>reply.type('application/javascript; charset=utf-8').send(readFileSync(new URL('./api/playground.js',import.meta.url),'utf8')));
  for(const url of ['/docs/view/:viewID/execute/:operationID','/docs/connections/:connectionID/keys/:keyID/execute/:operationID'])app.post(url,{
   onRequest:async(req,reply)=>{
    validatePlaygroundOrigin(origin,req.headers.origin,req.headers['x-penned-playground']);if(req.headers.authorization)throw new AccessError(400,'playground_uses_selected_key');
    const admission=await runTransaction(async db=>{const c=contextRoute(req.url),scope=c.viewID?await browserDocsScope(db,c.viewID,browserCookie(req),false):await connectionDocsScope(db,c.connectionID!,c.keyID!,browserCookie(req),false);if(!scope.executionEnabled)throw new AccessError(403,'playground_session_not_enabled');return admitDocumentationKey(db,scope.keyID);});
    admissions.set(req,admission);if(!admission.allowed){reply.header('Retry-After',String(admission.retryAfter));throw new AccessError(429,'rate_limit_exceeded');}
   },
   onResponse:async(req,reply)=>{const admission=admissions.get(req);if(!admission)return;admissions.delete(req);try{await finishRequest(admission,reply.statusCode<400,runTransaction);}catch{req.log.warn('Playground usage aggregate update failed');}}
  },async(req,reply)=>{
   const operationID=parse(z.string().regex(/^[A-Za-z0-9_]{1,256}$/),(req.params as any).operationID),c=contextRoute(req.url);
   const result=await runTransaction(async db=>{
    // Revalidate under lock in the execution transaction; persistent browsing
    // never bypasses current key, connection, Space, device or grant checks.
    const scope=c.viewID?await browserDocsScope(db,c.viewID,browserCookie(req)):await connectionDocsScope(db,c.connectionID!,c.keyID!,browserCookie(req));
    if(!scope.executionEnabled||admissions.get(req)?.keyID!==scope.keyID)throw new AccessError(401,'invalid_documentation_session');
    const op=playgroundOperation(catalog,scope.permissions,operationID),target=parsePlaygroundTarget(op,req.headers['x-penned-playground-target']),authorized=await authorizeJobKey(db,scope.keyID,operationID);
    if(authorized.connectionId!==scope.connectionID||authorized.spaceID!==scope.spaceID||authorized.libraryID!==scope.libraryID)throw new AccessError(403,'invalid_documentation_session');
    return dispatchRegisteredOperation(db,operationID,authorized,req,target.parameters,target.query,services);
   });protections(reply);
   if(result.binary){reply.header('X-Penned-Playground-Binary','1');reply.header('X-Penned-Original-Content-Type',result.binary.contentType);result.binary.contentType='application/octet-stream';result.binary.filename=result.binary.filename||'penned-attachment';}
   return sendOperationResult(reply,operationID,result);
  });
 }
 const browse=async(req:FastifyRequest,reply:FastifyReply)=>{
  try{
   const c=contextRoute(req.url);let scope:DocsScope|undefined;
   if(c.connectionID||c.viewID){try{scope=await scopeFor(req,c);}catch(error){if(!(error instanceof AccessError)||![401,403,404].includes(error.status))throw error;}}
   const ctx=context(c,scope),items=scope?scoped(scope.permissions):publicItems,publication=scope?publicationFor(items,scope.permissions):general;
   if(scope&&browserCookie(req))reply.header('Set-Cookie',cookie(browserCookie(req)!,c.base));
   let path=c.path.replace(/\/$/,'');if(path.startsWith('resource/'))path='reference/'+path.slice(9);
   if(path.startsWith('guide/')){const old=path.slice(6);path=['getting-started','authentication','permissions','errors'].includes(old)?old:old==='versioning'?'changelog':'guides/'+old;}
   if(path.startsWith('exports/')||formats.safeParse(path).success){
    if((c.connectionID||c.viewID)&&!scope)return reply.code(401).type('text/html; charset=utf-8').send(renderWebsite(general,undefined,publicItems,ctx,{status:401,title:'Restore your connection access',message:'Open Docs for this key in Penned again to download the private connection-scoped reference. You can also use public documentation downloads. No API secret belongs in the URL.'}));
    const format=formats.safeParse(path.startsWith('exports/')?path.slice(8):path);if(format.success)return output(reply,format.data,items,publication,scope?.permissions,scope?ctx.apiBase:undefined,c.base);
   }
   if(path==='search-index.json'){
    reply.header('Vary','Accept-Encoding');
    if(/\bgzip\b/.test(req.headers['accept-encoding']??'')){let payload=searchPayloads.get(publication);if(!payload){payload=gzipSync(JSON.stringify(publication.search));searchPayloads.set(publication,payload);}return reply.header('Content-Encoding','gzip').type('application/json').send(payload);}
    return reply.type('application/json').send(publication.search);
   }
   const page=publication.pages.find(p=>p.path===path);
   return reply.code(page?200:404).type('text/html; charset=utf-8').send(renderWebsite(publication,page,items,ctx,page?undefined:{status:404,title:'This documentation page is unavailable',message:'The address may be incorrect, the operation may no longer be enabled, or it may not be available to this key. Browse the current reference or search the documentation.'}));
  }catch(error){
   req.log.warn({event:'documentation_browse_unavailable',requestId:req.id},'Documentation context unavailable');const status=error instanceof AccessError&&error.status<500?error.status:503;reply.removeHeader('Content-Disposition');
   return reply.code(status).type('text/html; charset=utf-8').send(renderWebsite(general,undefined,publicItems,{base:'/docs',apiBase:apiOrigin+'/connections/CONNECTION_ID'},{status,title:status===503?'Connection context is temporarily unavailable':'Documentation access needs attention',message:'Your instructional documentation is still available. Browse the public reference, or open Docs in Penned again to restore private connection access.'}));
  }
 };
 app.get('/docs',browse);app.get('/docs/*',browse);
}
