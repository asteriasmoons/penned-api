import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {readFileSync} from 'node:fs';
import {z} from 'zod';
import {transaction} from './database.js';
import {requireAccount} from './account-service.js';
import {AccessError,authorizeJobKey} from './auth/authorization.js';
import {dispatchRegisteredOperation,sendOperationResult} from './api/routes.js';
import {admitDocumentationKey,finishRequest} from './connection-usage.js';
import type {DownstreamServices} from './api/downstream.js';
import {playgroundOperation,parsePlaygroundTarget,validatePlaygroundOrigin} from './documentation-playground-policy.js';
import {playgroundPanel} from './documentation-playground-ui.js';
import {parse} from './api/behavior.js';
import {documentationOrigin,issueDocsLaunch,redeemDocsLaunch,browserDocsScope,keyDocsScope} from './documentation-service.js';
import {filterDocumentation,renderOpenAPI,renderPostman,renderMarkdown,type DocOperation} from './documentation-policy.js';
import {renderExamples} from './documentation-examples.js';
const id=z.string().min(1).max(256);
const view=z.object({viewID:z.string().uuid()});
const formats=z.enum(['openapi','postman','markdown','llms','llms-full','agent','editor']);
const slug=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const escape=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const browserCookie=(request:FastifyRequest)=>/(?:^|;\s*)__Secure-penned_docs=([A-Za-z0-9_-]{43})(?:;|$)/.exec(request.headers.cookie??'')?.[1];
const protections=(reply:FastifyReply)=>reply.header('Cache-Control','private, no-store, max-age=0').header('Referrer-Policy','no-referrer').header('X-Content-Type-Options','nosniff').header('X-Robots-Tag','noindex, nofollow, noarchive').header('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
const groupItems=(items:DocOperation[])=>{
 const groups=new Map<string,DocOperation[]>();
 for(const op of items){const group=groups.get(op.group)??[];group.push(op);groups.set(op.group,group);}
 return groups;
};
const shell=(body:string)=>'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Penned Connect Documentation</title><link rel="stylesheet" href="/docs/reference.css"></head><body><main>'+body+'</main></body></html>';
const agent='Use only the operations in this current key-scoped reference. Never expose credentials. Discover real resource IDs from authorized responses; respect conditional grants, revisions, idempotency, occurrence IDs, pagination and errors. Live playground requests use the selected key’s current permissions and the same API dispatcher. They can change actual Penned data. Downloaded references are snapshots; refresh permissions before execution.';
function resourceMarkdown(items:DocOperation[]){
 return renderMarkdown(items)+items.map(op=>'\n## '+op.operationId+' examples\n\n'+Object.entries(renderExamples(op)).map(([language,code])=>'### '+language+'\n\n'+code).join('\n\n')).join('\n');
}
export function registerDocumentationRoutes(app:FastifyInstance,services?:DownstreamServices,runTransaction:typeof transaction=transaction){
 if(process.env.CONNECT_DOCS_ENABLED!=='true')return;
 const origin=documentationOrigin();
 const playgroundEnabled=process.env.CONNECT_PLAYGROUND_ENABLED==='true';
 const apiOrigin=process.env.CONNECT_API_ORIGIN||origin;
 if(playgroundEnabled){
  const url=new URL(apiOrigin);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw new Error('Invalid Connect API origin');
 }
 const admissions=new WeakMap<FastifyRequest,Awaited<ReturnType<typeof admitDocumentationKey>>>();
 const playParams=view.extend({operationID:z.string().regex(/^[A-Za-z0-9_]{1,256}$/)});

 const catalog=JSON.parse(readFileSync(new URL('./documentation/catalog.json',import.meta.url),'utf8')).operations as DocOperation[];
 const editor=JSON.parse(readFileSync(new URL('./editor/registered-schema.json',import.meta.url),'utf8'));
 const blueprint=JSON.parse(readFileSync(new URL('./api/documentation-blueprint.json',import.meta.url),'utf8'));
 // Catalog was generated from the exact deployed route and auth registry.
 // Refuse an enabled website when no external operation is actually registered.
 if(!catalog.some(x=>x.enabled))throw new Error('No verified Connect routes are enabled');
 const scoped=(permissions:Record<string,string>)=>filterDocumentation(catalog,permissions);
 const allowedGuides=(items:DocOperation[],permissions:Record<string,string>)=>{
  const names=['getting-started','authentication','permissions','errors','rate-limits','versioning'];
  if(items.some(x=>x.queryParameters?.includes('limit')))names.push('pagination');
  if(items.some(x=>!['GET','HEAD'].includes(x.method)))names.push('revisions');
  if(items.some(x=>x.path.includes('/attachments')))names.push('attachments');
  if(items.some(x=>x.path.includes('/webhooks')||x.path==='/v1/changes'))names.push('webhooks');
  if(items.some(x=>x.asyncEligible||x.path.includes('/operations/')))names.push('operations');
  if(permissions.blocks)names.push('editor');
  return names;
 };
 const liveGuide=(key:string)=>String(blueprint.guides[key].body).replace('The current Builder Engine produces review contracts; no public endpoint is active.','Use only enabled operations shown in this reference.');
 const output=(reply:FastifyReply,format:z.infer<typeof formats>,items:DocOperation[],permissions:Record<string,string>,base?:string)=>{
  protections(reply);
  if(format==='openapi')return reply.type('application/json').send(renderOpenAPI(items));
  if(format==='postman')return reply.type('application/json').send(renderPostman(items));
  if(format==='agent')return reply.type('application/json').send({instructions:agent,operations:items.map(op=>({...op,examples:renderExamples(op)}))});
  if(format==='editor'){
   if(!['read','write','read_write'].includes(permissions.blocks??''))throw new AccessError(403,'insufficient_permission');
   return reply.type('application/json').send(editor);
  }
  if(format==='llms')return reply.type('text/plain; charset=utf-8').send('# Penned Connect\n\n'+agent+'\n\n'+[...groupItems(items)].map(([group,ops])=>'- '+group+(base?' ('+base+'/resource/'+slug(group)+')':' — '+ops.map(o=>o.operationId).join(', '))).join('\n')+'\n');
  if(format==='llms-full')return reply.type('text/plain; charset=utf-8').send(agent+'\n\n'+resourceMarkdown(items));
  return reply.type('text/markdown; charset=utf-8').send(resourceMarkdown(items));
 };
 app.addHook('onSend',async(req,reply,payload)=>{if(req.url.startsWith('/docs/')||req.url.includes('/docs-launch'))protections(reply);return payload;});
 app.post('/internal/connections/:connectionID/keys/:keyID/docs-launch',async req=>{
  const p=parse(z.object({connectionID:id,keyID:id}),req.params);
  return runTransaction(async db=>issueDocsLaunch(db,await requireAccount(db,req.headers.authorization),p.connectionID,p.keyID,playgroundEnabled));
 });
 app.get('/internal/connections/:connectionID/keys/:keyID/ai-bundle',async(req,reply)=>{
  const p=parse(z.object({connectionID:id,keyID:id}),req.params);
  const scope=await runTransaction(async db=>{
   const account=await requireAccount(db,req.headers.authorization);
   const row=(await db.query('SELECT k.permissions FROM api_keys k JOIN api_connections c ON c.id=k.connection_id JOIN spaces s ON s.id=c."spaceID" JOIN libraries l ON l.id=s."libraryID" WHERE k.id=$1 AND c.id=$2 AND l.id=$3 AND l."ownerKey"=$4 AND c."ownerKey"=$4 AND k.revoked_at IS NULL AND c.revoked_at IS NULL AND NOT s."isArchived" FOR SHARE OF k,c,s,l',[p.keyID,p.connectionID,account.libraryID,account.ownerKey])).rows[0];
   if(!row)throw new AccessError(404,'key_not_found');
   return row.permissions as Record<string,string>;
  });
  const items=scoped(scope);
  protections(reply);
  return reply.send({instructions:agent,baseURL:apiOrigin+'/connections/'+encodeURIComponent(p.connectionID),permissions:scope,operations:items.map(op=>({...op,examples:renderExamples(op)})),openapi:renderOpenAPI(items),...(scope.blocks?{editor}:{})});
 });
 app.get('/docs/start',(_req,reply)=>reply.type('text/html; charset=utf-8').send(shell('<h1>Opening your documentation</h1><p id="message">Connecting to your selected key…</p><script src="/docs/start.js" defer></script>')));
 app.get('/docs/start.js',(_req,reply)=>reply.type('application/javascript; charset=utf-8').send("const ticket=location.hash.slice(1); history.replaceState(null,'','/docs/start'); const message=document.getElementById('message'); (async()=>{try{if(!/^[A-Za-z0-9_-]{43}$/.test(ticket))throw Error(); const r=await fetch('/docs/exchange',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})});if(!r.ok)throw Error();const j=await r.json();if(!/^\\/docs\\/view\\/[0-9a-f-]{36}$/i.test(j.path))throw Error();location.replace(j.path);}catch{message.textContent='This documentation link is unavailable or expired. Open Docs from Penned again.';}})();"));
 app.get('/docs/reference.css',(_req,reply)=>reply.type('text/css; charset=utf-8').send('html{color-scheme:dark;background:#080808;color:#ededed;font-family:system-ui,sans-serif}main{max-width:1000px;margin:0 auto;padding:24px}h1,h2{letter-spacing:-.025em}a{color:#bfa6ff}nav{display:flex;flex-wrap:wrap;gap:12px}section{border-top:1px solid #343434;padding:16px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#151515;border:1px solid #333;border-radius:10px;padding:12px}code{overflow-wrap:anywhere}summary{cursor:pointer}.playground{margin:18px 0;padding:16px;border:1px solid #555;border-radius:12px}.playground label{display:block;margin:10px 0}.playground input,.playground select,.playground textarea{display:block;box-sizing:border-box;width:100%;margin:5px 0;padding:10px;background:#111;color:#eee;border:1px solid #666;border-radius:6px;font:inherit}.playground textarea{font-family:monospace;resize:vertical}.playground button{margin:6px 8px 6px 0;padding:9px 12px;border-radius:6px;border:1px solid #666;background:#252525;color:#fff;cursor:pointer}.playground button:disabled{opacity:.5;cursor:wait}.request-url{overflow-wrap:anywhere}.live-note{color:#f0c68a}.json-key{color:#bfa6ff}.json-string{color:#a9e3bb}.json-number{color:#8bd5ff}.json-literal{color:#f0c68a}[hidden]{display:none!important}'));
 app.post('/docs/exchange',async(req,reply)=>{
  if(req.headers.origin!==origin)throw new AccessError(403,'invalid_documentation_origin');
  const b=parse(z.object({ticket:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict(),req.body);
  const result=await runTransaction(db=>redeemDocsLaunch(db,b.ticket));
  const path='/docs/view/'+result.viewID;
  return reply.header('Set-Cookie','__Secure-penned_docs='+result.browser+'; Path='+path+'; Max-Age=1800; Secure; HttpOnly; SameSite=Strict').send({path});
 });
 app.get('/docs/key-contract',async(req,reply)=>{
  const q=parse(z.object({format:formats.default('openapi')}).strict(),req.query);
  const scope=await runTransaction(db=>keyDocsScope(db,req.headers.authorization));
  return output(reply,q.format,scoped(scope.permissions),scope.permissions);
 });
 const getScope=async(req:FastifyRequest,viewID:string)=>runTransaction(db=>browserDocsScope(db,viewID,browserCookie(req)));
 if(playgroundEnabled){
  app.get('/docs/playground.js',(_req,reply)=>reply.type('application/javascript; charset=utf-8').send(readFileSync(new URL('./api/playground.js',import.meta.url),'utf8')));
  app.post('/docs/view/:viewID/execute/:operationID',{
   onRequest:async(req,reply)=>{
    validatePlaygroundOrigin(origin,req.headers.origin,req.headers['x-penned-playground']);
    if(req.headers.authorization)throw new AccessError(400,'playground_uses_selected_key');
    const p=parse(playParams,req.params);
    const admission=await runTransaction(async db=>{
     const scope=await browserDocsScope(db,p.viewID,browserCookie(req),false);
     if(!scope.executionEnabled)throw new AccessError(403,'playground_session_not_enabled');
     return admitDocumentationKey(db,scope.keyID);
    });
    admissions.set(req,admission);
    if(!admission.allowed){reply.header('Retry-After',String(admission.retryAfter));throw new AccessError(429,'rate_limit_exceeded');}
   },
   onResponse:async(req,reply)=>{
    const admission=admissions.get(req);if(!admission)return;
    admissions.delete(req);
    try{await finishRequest(admission,reply.statusCode<400,runTransaction);}catch{req.log.warn('Playground usage aggregate update failed');}
   }
  },async(req,reply)=>{
   const p=parse(playParams,req.params);
   const result=await runTransaction(async db=>{
    // Revalidate the session under lock in the execution transaction itself:
    // rotation, revocation, sign-out and grant changes cannot be bypassed.
    const scope=await browserDocsScope(db,p.viewID,browserCookie(req));
    if(!scope.executionEnabled||admissions.get(req)?.keyID!==scope.keyID)throw new AccessError(401,'invalid_documentation_session');
    const op=playgroundOperation(catalog,scope.permissions,p.operationID);
    const target=parsePlaygroundTarget(op,req.headers['x-penned-playground-target']);
    const authorized=await authorizeJobKey(db,scope.keyID,p.operationID);
    if(authorized.connectionId!==scope.connectionID||authorized.spaceID!==scope.spaceID||authorized.libraryID!==scope.libraryID)throw new AccessError(403,'invalid_documentation_session');
    return dispatchRegisteredOperation(db,p.operationID,authorized,req,target.parameters,target.query,services);
   });
   protections(reply);
   if(result.binary){
    // The browser must treat arbitrary file bytes as a download, never a page.
    reply.header('X-Penned-Playground-Binary','1');
    reply.header('X-Penned-Original-Content-Type',result.binary.contentType);
    result.binary.contentType='application/octet-stream';
    result.binary.filename=result.binary.filename||'penned-attachment';
   }
   return sendOperationResult(reply,p.operationID,result);
  });
 }
 app.get('/docs/view/:viewID',async(req,reply)=>{
  const p=parse(view,req.params),scope=await getScope(req,p.viewID),items=scoped(scope.permissions),base='/docs/view/'+p.viewID;
  const links=[...groupItems(items)].map(([group,ops])=>'<li><a href="'+base+'/resource/'+slug(group)+'">'+escape(group)+'</a> ('+ops.length+')</li>').join('');
  const guides=allowedGuides(items,scope.permissions).map(key=>'<li><a href="'+base+'/guide/'+key+'">'+escape(blueprint.guides[key].title)+'</a></li>').join('');
  const exports=['openapi','postman','markdown','llms','llms-full','agent',...(scope.permissions.blocks?['editor']:[])].map(f=>'<a href="'+base+'/'+f+'">'+escape(f)+'</a>').join('');
  return reply.type('text/html; charset=utf-8').send(shell('<h1>Penned Connect</h1><p>'+ (playgroundEnabled&&scope.executionEnabled?'Live playground enabled for this selected key.':'Reference only. Open Docs from Penned again when live execution is enabled.')+'</p><p>Space: '+escape(scope.spaceName)+' · Connection: '+escape(scope.connectionName)+' · Key: '+escape(scope.keyName)+'</p><p>'+items.length+' enabled operations for this key. Only the selected key’s current permissions are shown.</p><h2>Reference</h2><ul>'+links+'</ul><h2>Guides</h2><ul>'+guides+'</ul><h2>Exports</h2><nav>'+exports+'</nav><h2>Permissions</h2><pre>'+escape(JSON.stringify(scope.permissions,null,2))+'</pre><p>'+escape(agent)+'</p>'));
 });
 app.get('/docs/view/:viewID/resource/:slug',async(req,reply)=>{
  const p=parse(view.extend({slug:z.string().regex(/^[a-z0-9-]+$/)}),req.params),scope=await getScope(req,p.viewID);
  const items=scoped(scope.permissions).filter(op=>slug(op.group)===p.slug);
  if(!items.length)throw new AccessError(404,'documentation_resource_not_found');
  const content=items.map(op=>'<section><h2>'+escape(op.method+' '+op.path)+'</h2><p>'+escape(op.summary)+'</p><pre>'+escape(renderMarkdown([op]))+'</pre>'+Object.entries(renderExamples(op)).map(([lang,code])=>'<details><summary>'+escape(lang)+'</summary><pre>'+escape(code)+'</pre></details>').join('')+(playgroundEnabled&&scope.executionEnabled?playgroundPanel(op,'/docs/view/'+p.viewID,new URL(apiOrigin).origin):'')+'</section>').join('');
  return reply.type('text/html; charset=utf-8').send(shell('<nav><a href="/docs/view/'+p.viewID+'">Reference home</a></nav><h1>'+escape(items[0].group)+'</h1>'+content+(playgroundEnabled&&scope.executionEnabled?'<script src="/docs/playground.js" defer></script>':'')));
 });
 app.get('/docs/view/:viewID/guide/:slug',async(req,reply)=>{
  const p=parse(view.extend({slug:z.string().regex(/^[a-z0-9-]+$/)}),req.params),scope=await getScope(req,p.viewID);
  if(!allowedGuides(scoped(scope.permissions),scope.permissions).includes(p.slug))throw new AccessError(404,'documentation_resource_not_found');
  return reply.type('text/html; charset=utf-8').send(shell('<nav><a href="/docs/view/'+p.viewID+'">Reference home</a></nav><h1>'+escape(blueprint.guides[p.slug].title)+'</h1><p>'+escape(liveGuide(p.slug))+'</p>'));
 });
 app.get('/docs/view/:viewID/:format',async(req,reply)=>{
  const p=parse(view.extend({format:formats}),req.params),scope=await getScope(req,p.viewID);
  return output(reply,p.format,scoped(scope.permissions),scope.permissions,'/docs/view/'+p.viewID);
 });
}
