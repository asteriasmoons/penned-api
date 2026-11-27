import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {lookup} from 'node:dns/promises';
import {request as httpsRequest} from 'node:https';
import {request as httpRequest, type IncomingMessage} from 'node:http';
import type {FastifyRequest} from 'fastify';
import type {UploadInput} from './api/downstream.js';
import {AccessError} from './auth/authorization.js';
import {maximumBytes,publicAddress,safeFilename,validateFileSize} from './attachment-policy.js';
export type StagedFile=UploadInput&{source:string};
export async function stageStream(stream:Readable,filename:string,mimeType?:string|null,documentID?:string,limit=maximumBytes(),signal?:AbortSignal):Promise<StagedFile>{
 const dir=await mkdtemp(join(tmpdir(),'penned-attachment-')),source=join(dir,'content');
 let bytes=0;const hash=createHash('sha256');const dispose=()=>rm(dir,{recursive:true,force:true});
 try{
  const meter=new Transform({transform(chunk,_encoding,cb){bytes+=chunk.length;try{validateFileSize(bytes,limit,null);hash.update(chunk);cb(null,chunk);}catch(e){cb(e as Error);}}});
  await pipeline(stream,meter,createWriteStream(source,{flags:'wx',mode:0o600}),{signal});
  return {filename:safeFilename(filename),mimeType,documentID,source,sha256:hash.digest('hex'),bytes,dispose};
 }catch(e){await dispose();throw e;}
}
export async function readMultipart(request:FastifyRequest):Promise<StagedFile>{
 let file:StagedFile|undefined,documentID:string|undefined,revision:string|undefined;
 try{
  for await(const part of request.parts({limits:{files:1,fields:4,parts:5,fileSize:maximumBytes(),fieldSize:4096}})){
   if(part.type==='file'){
    if(file||part.fieldname!=='file')throw new AccessError(422,'invalid_upload_part');
    file=await stageStream(part.file,part.filename,part.mimetype);
    if(part.file.truncated)throw new AccessError(413,'attachment_too_large');
   }else if(part.fieldname==='documentID'&&typeof part.value==='string'&&documentID===undefined)documentID=part.value;
   else if(part.fieldname==='revision'&&typeof part.value==='string'&&revision===undefined)revision=part.value;
   else throw new AccessError(422,'invalid_upload_field');
  }
  if(!file)throw new AccessError(422,'upload_required');return {...file,documentID,revision};
 }catch(e){await file?.dispose();throw e;}
}
async function openPublicURL(raw:string,signal:AbortSignal,redirects=0):Promise<{response:IncomingMessage;url:URL}>{
 if(redirects>3)throw new AccessError(422,'too_many_redirects');
 let url:URL;try{url=new URL(raw);}catch{throw new AccessError(422,'invalid_url');}
 if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.port&&url.port!==(url.protocol==='https:'?'443':'80'))throw new AccessError(422,'invalid_url');
 const hostname=url.hostname.replace(/^\[|\]$/g,'');
 const addresses=await lookup(hostname,{all:true,verbatim:true});
 if(signal.aborted||!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw new AccessError(422,'nonpublic_url');
 const address=addresses[0],send=url.protocol==='https:'?httpsRequest:httpRequest;
 const response=await new Promise<IncomingMessage>((resolve,reject)=>{
  const req=send(url,{method:'GET',signal,agent:false,...{autoSelectFamily:false},lookup:(_host,_options,callback)=>callback(null,address.address,address.family),headers:{'Accept-Encoding':'identity','User-Agent':'Penned-Attachment-Import/1'}},resolve);
  req.on('error',reject);req.end();
 });
 const status=response.statusCode??0;
 if([301,302,303,307,308].includes(status)&&response.headers.location){response.destroy();return openPublicURL(new URL(response.headers.location,url).href,signal,redirects+1);}
 if(status<200||status>=300||response.headers['content-encoding']&&!['identity'].includes(response.headers['content-encoding'])){response.destroy();throw new AccessError(422,'url_download_failed');}
 return {response,url};
}
export async function stageURL(raw:string,filename?:string,limit=maximumBytes()){
 const signal=AbortSignal.timeout(60000);const {response,url}=await openPublicURL(raw,signal);
 try{
  const length=response.headers['content-length'];if(length!==undefined)validateFileSize(Number(length),limit,null);
  const name=filename??decodeURIComponent(url.pathname.split('/').pop()||'attachment');
  return await stageStream(response,name,typeof response.headers['content-type']==='string'?response.headers['content-type'].split(';')[0]:null,undefined,limit,signal);
 }catch(e){response.destroy();throw e;}
}
