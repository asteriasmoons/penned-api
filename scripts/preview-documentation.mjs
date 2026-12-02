import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {renderWebsite} from '../dist/documentation-website.js';
import {documentationCSS,documentationJS} from '../dist/documentation-assets.js';
const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
const publication=read('../dist/private-documentation/site.json'),items=read('../dist/private-documentation/catalog.json').operations.filter(op=>op.enabled);
const search=gzipSync(JSON.stringify(publication.search));
let port=Number(process.env.DOCS_PORT??4325);
const server=createServer((req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');
 if(path==='/'){res.writeHead(302,{Location:'/docs'});res.end();return;}
 const assets={'/docs/reference.css':['text/css',documentationCSS],'/docs/site.js':['application/javascript',documentationJS],'/docs/brand.png':['image/png',readFileSync(new URL('../dist/api/documentation-brand.png',import.meta.url))]};
 if(assets[path]){res.writeHead(200,{'Content-Type':assets[path][0]});res.end(assets[path][1]);return;}
 const downloads={openapi:['application/json','openapi.json'],postman:['application/json','postman.collection.json'],markdown:['text/markdown','reference.md'],agent:['application/json','agent-contract.json'],llms:['text/plain','llms.txt'],'llms-full':['text/plain','llms-full.txt'],editor:['application/json','editor-schema.json']};
 const format=path.startsWith('/docs/exports/')?path.slice(14):'';
 if(downloads[format]){const [type,file]=downloads[format];res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Content-Disposition':'attachment; filename="penned-'+file+'"'});res.end(readFileSync(new URL('../dist/documentation/'+file,import.meta.url)));return;}
 if(path==='/docs/search-index.json'){const compressed=/\bgzip\b/.test(req.headers['accept-encoding']??'');res.writeHead(200,{'Content-Type':'application/json','Vary':'Accept-Encoding',...(compressed?{'Content-Encoding':'gzip'}:{})});res.end(compressed?search:JSON.stringify(publication.search));return;}
 const key=path.replace(/^\/docs\/?/,'').replace(/\/$/,''),page=publication.pages.find(p=>p.path===key);
 res.writeHead(page?200:404,{'Content-Type':'text/html; charset=utf-8'});
 res.end(renderWebsite(publication,page,items,{base:'/docs',apiBase:'https://YOUR_API_HOST/connections/CONNECTION_ID'},page?undefined:{status:404,title:'Page not found',message:'Browse the generated reference or use documentation search. This local preview does not execute API requests.'}));
});
server.on('error',error=>{if(error.code==='EADDRINUSE'){port++;server.listen(port,'127.0.0.1');}else throw error;});
server.listen(port,'127.0.0.1',()=>console.log('Penned documentation preview: http://127.0.0.1:'+port+'/docs (public artifacts only; no database or execution access)'));
