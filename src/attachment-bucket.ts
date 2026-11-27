import {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand,ListObjectsV2Command} from '@aws-sdk/client-s3';
import {getSignedUrl} from '@aws-sdk/s3-request-presigner';
import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';
import {signedDownloadTTL,signedUploadTTL} from './attachment-policy.js';

export interface Bucket {
 put(key:string,path:string,bytes:number):Promise<void>;
 get(key:string):Promise<Readable>;
 remove(key:string):Promise<void>;
 signedPut(key:string,bytes:number,ttl?:number):Promise<string>;
 signedGet(key:string,filename:string):Promise<string>;
 list(prefix:string):AsyncIterable<{key:string;modified:Date}>;
}
export function railwayBucket():Bucket{
 const {BUCKET,ENDPOINT,REGION,ACCESS_KEY_ID,SECRET_ACCESS_KEY}=process.env;
 if(!BUCKET||!ENDPOINT||!REGION||!ACCESS_KEY_ID||!SECRET_ACCESS_KEY)throw new Error('Railway bucket credentials are required');
 const endpoint=new URL(ENDPOINT);
 if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password)throw new Error('Invalid Railway bucket endpoint');
 const client=new S3Client({endpoint:ENDPOINT,region:REGION,credentials:{accessKeyId:ACCESS_KEY_ID,secretAccessKey:SECRET_ACCESS_KEY},forcePathStyle:process.env.BUCKET_PATH_STYLE==='true',requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED'});
 return {
  async put(key,path,bytes){await client.send(new PutObjectCommand({Bucket:BUCKET,Key:key,Body:createReadStream(path),ContentLength:bytes,ContentType:'application/octet-stream'}));},
  async get(key){const r=await client.send(new GetObjectCommand({Bucket:BUCKET,Key:key}));if(!r.Body)throw new Error('Missing object body');return r.Body as Readable;},
  async remove(key){await client.send(new DeleteObjectCommand({Bucket:BUCKET,Key:key}));},
  async signedPut(key,bytes,ttl=signedUploadTTL){return getSignedUrl(client,new PutObjectCommand({Bucket:BUCKET,Key:key,ContentLength:bytes,ContentType:'application/octet-stream'}),{expiresIn:ttl,signableHeaders:new Set(['content-length','content-type'])});},
  async signedGet(key,filename){return getSignedUrl(client,new GetObjectCommand({Bucket:BUCKET,Key:key,ResponseContentType:'application/octet-stream',ResponseContentDisposition:"attachment; filename*=UTF-8''"+encodeURIComponent(filename)}),{expiresIn:signedDownloadTTL});},
  async *list(prefix){let token:string|undefined;do{const r=await client.send(new ListObjectsV2Command({Bucket:BUCKET,Prefix:prefix,ContinuationToken:token}));for(const o of r.Contents??[])if(o.Key&&o.LastModified)yield {key:o.Key,modified:o.LastModified};token=r.IsTruncated?r.NextContinuationToken:undefined;}while(token);}
 };
}
