import sharp from 'sharp';
import {fileTypeFromFile} from 'file-type';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {dirname,join} from 'node:path';
import {stageStream,type StagedFile} from './attachment-input.js';
const exec=promisify(execFile);
export type Media={kind:'image'|'video'|'audio'|'pdf'|'file';mimeType:string;uti:string|null;width?:number;height?:number};
const supportedRaster=new Set(['image/png','image/jpeg','image/gif','image/webp','image/tiff','image/bmp','image/heic','image/heif','image/avif']);
export async function inspectMedia(file:StagedFile):Promise<Media>{
 const type=await fileTypeFromFile(file.source).catch(()=>undefined);
 const mime=type?.mime??'application/octet-stream';
 if(supportedRaster.has(mime)){
  try{const m=await sharp(file.source,{limitInputPixels:40_000_000}).metadata();const rotate=[5,6,7,8].includes(m.orientation??1);return {kind:'image',mimeType:mime,uti:null,width:rotate?m.height:m.width,height:rotate?m.width:m.height};}catch{return {kind:'file',mimeType:mime,uti:null};}
 }
 if(mime==='application/pdf')return {kind:'pdf',mimeType:mime,uti:'com.adobe.pdf'};
 if(mime.startsWith('video/'))return {kind:'video',mimeType:mime,uti:null};
 if(mime.startsWith('audio/'))return {kind:'audio',mimeType:mime,uti:null};
 if(file.bytes<=16*1024*1024&&(file.filename.toLowerCase().endsWith('.svg')||file.mimeType==='image/svg+xml')){
  const source=(await readFile(file.source,'utf8')).trim();
  // No external URLs, event attributes, DTDs, scripts, CSS URLs or foreign content.
  if(/^(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(source)&&!/<!(?:doctype|entity)|<\s*(?:script|foreignObject)|<\?xml-stylesheet|<\s*(?:image|use|style)|@import|javascript:|\bon[a-z]+\s*=|(?:href\s*=\s*["']\s*(?!#)|url\s*\()/i.test(source))return {kind:'image',mimeType:'image/svg+xml',uti:'public.svg-image'};
 }
 return {kind:'file',mimeType:mime,uti:null};
}
export async function makePreview(file:StagedFile,media:Media):Promise<{status:'ready'|'unsupported'|'failed';file?:StagedFile}>{
 if(!['image','video','pdf'].includes(media.kind))return {status:'unsupported'};
 const out=join(dirname(file.source),'preview.png');
 try{
  if(media.kind==='image')await sharp(file.source,{limitInputPixels:40_000_000,density:96}).rotate().resize({width:1000,height:1000,fit:'inside',withoutEnlargement:true}).png().toFile(out);
  else if(media.kind==='video')await exec('ffmpeg',['-nostdin','-v','error','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm,avi,mpeg,mpegts,ogg,flv,asf','-threads','1','-i',file.source,'-frames:v','1','-vf','scale=1000:1000:force_original_aspect_ratio=decrease','-y',out],{timeout:15000,maxBuffer:128*1024});
  else await exec('pdftoppm',['-f','1','-l','1','-scale-to','1000','-png','-singlefile',file.source,out.slice(0,-4)],{timeout:15000,maxBuffer:128*1024});
  const info=await stat(out);if(info.size>8*1024*1024)return {status:'failed'};
  return {status:'ready',file:await stageStream(createReadStream(out),'Preview.png','image/png',undefined,8*1024*1024)};
 }catch{return {status:'failed'};}
}
