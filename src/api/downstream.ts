// Stage 5 endpoint boundary. Implementations are supplied by Stages 6/7 and the publishing bridge.
// No live storage or synchronization service is created by this module.
import type {PoolClient} from 'pg';
import type {FastifyRequest} from 'fastify';
import type {Readable} from 'node:stream';
import type {ResourceScope} from '../resource-scope.js';
import type {AssetCopy} from '../resource-clone.js';
import {AccessError} from '../auth/authorization.js';
export type UploadInput={documentID?:string;revision?:string;filename:string;mimeType?:string|null;sha256:string;bytes:number;source:unknown;dispose:()=>Promise<void>};
export type BinaryResult={stream:Readable;contentType:string;byteCount?:number;filename?:string};
export type SignedDownload={url:string;expiresIn:number;filename:string};
export type Replacement={id:string;revision:string};
export type SignedUploadInput={documentID:string;filename:string;mimeType?:string|null;bytes:number;sha256:string;replace?:Replacement};
export interface DownstreamServices {
 copyAssets?:AssetCopy;
 purgeDocument?:(db:PoolClient,s:ResourceScope,documentID:string,revision:string)=>Promise<{id:string;deleted:boolean}>;
 readUpload?:(request:FastifyRequest,s:ResourceScope)=>Promise<UploadInput>;
 uploadAttachment?:(db:PoolClient,s:ResourceScope,input:UploadInput&{documentID:string},nativeIdentity?:{id:string;relativePath:string})=>Promise<Record<string,unknown>>;
 updateAttachment?:(db:PoolClient,s:ResourceScope,attachmentID:string,revision:string,input:{filename?:string;file?:UploadInput;restore?:boolean;restoreReferences?:boolean;nativeRelativePath?:string})=>Promise<Record<string,unknown>>;
 deleteAttachment?:(db:PoolClient,s:ResourceScope,attachmentID:string,revision:string,input?:{cascade?:boolean})=>Promise<Record<string,unknown>>;
 downloadAttachment?:(db:PoolClient,s:ResourceScope,attachmentID:string,variant:'content'|'thumbnail',delivery?:'stream'|'signed')=>Promise<BinaryResult|SignedDownload>;
 importAttachmentURL?:(db:PoolClient,s:ResourceScope,input:{documentID:string;url:string;filename?:string;replace?:Replacement})=>Promise<Record<string,unknown>>;
 beginAttachmentUpload?:(db:PoolClient,s:ResourceScope,input:SignedUploadInput)=>Promise<{uploadID:string;expiresAt:string}>;
 signAttachmentUpload?:(db:PoolClient,s:ResourceScope,uploadID:string)=>Promise<Record<string,unknown>>;
 completeAttachmentUpload?:(db:PoolClient,s:ResourceScope,uploadID:string,expectedDocumentID?:string,expectedReplacementID?:string)=>Promise<Record<string,unknown>>;
 archiveNativeAsset?:(db:PoolClient,s:ResourceScope,input:UploadInput&{documentID:string})=>Promise<{path:string;sha256:string;bytes:number}>;
 readNativeAsset?:(db:PoolClient,s:{libraryID:string},path:string)=>Promise<BinaryResult&{sha256:string}>;
 readPublication?:(db:PoolClient,s:ResourceScope,documentID:string)=>Promise<Record<string,unknown>>;
 readChanges?:(db:PoolClient,s:ResourceScope,query:{cursor?:string;limit:number})=>Promise<{data:unknown[];nextCursor:string;hasMore:boolean}>;
}
export function requireService<K extends keyof DownstreamServices>(services:DownstreamServices|undefined,name:K):NonNullable<DownstreamServices[K]>{
 const service=services?.[name];
 if(!service)throw new AccessError(503,'dependent_service_not_ready');
 return service as NonNullable<DownstreamServices[K]>;
}
