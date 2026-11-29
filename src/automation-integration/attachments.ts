import {Readable} from 'node:stream';
import type {PoolClient} from 'pg';
import {AccessError} from '../auth/authorization.js';
import {requireGrant,type ResourceScope} from '../resource-scope.js';
import {stageStream} from '../attachment-input.js';
import {requireService,type DownstreamServices} from '../api/downstream.js';
import {assertJSON,type JSONValue} from '../automation/types.js';

export async function attachmentAction(db:PoolClient,s:ResourceScope,action:string,p:any,services:DownstreamServices):Promise<JSONValue>{
 if(action==='attachments.upload'){
  requireGrant(s,'attachments','write');requireGrant(s,'documents','write');
  const file=p.file;
  if(!file||file.encoding!=='base64'||typeof file.data!=='string'||typeof file.name!=='string')throw new AccessError(422,'file_required');
  const bytes=Buffer.from(file.data,'base64');
  if(bytes.length>524288||bytes.toString('base64')!==file.data)throw new AccessError(422,'invalid_file');
  const staged=await stageStream(Readable.from(bytes),file.name,file.mimeType,p.documentID,524288);
  try{const result=JSON.parse(JSON.stringify(await requireService(services,'uploadAttachment')(db,s,{...staged,documentID:p.documentID})));assertJSON(result);return result;}finally{await staged.dispose();}
 }
 requireGrant(s,'attachments','read');requireGrant(s,'documents','read');
 const result=await requireService(services,'downloadAttachment')(db,s,p.attachmentID,'content','stream');
 if(!('stream'in result))throw new AccessError(503,'attachment_stream_unavailable');
 const chunks:Buffer[]=[];let size=0;
 for await(const chunk of result.stream){const b=Buffer.from(chunk);size+=b.length;if(size>524288){result.stream.destroy();throw new AccessError(413,'automation_file_too_large');}chunks.push(b);}
 return {id:p.attachmentID,name:result.filename??'Attachment',mimeType:result.contentType,encoding:'base64',data:Buffer.concat(chunks).toString('base64'),bytes:size};
}
