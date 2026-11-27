import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes} from 'node:crypto';
import {AccessError} from './auth/authorization.js';
import {permitted,type ResourceScope} from './resource-scope.js';
export type FeedScope=ResourceScope&{keyId?:string;connectionId?:string};
export type EventScope={space_id:string|null;category:string|null;required_categories:string[]};
export function parseCursor(value:string):bigint{
 if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(value)||BigInt(value)>9223372036854775807n)throw new AccessError(422,'invalid_sync_cursor');
 return BigInt(value);
}
export function canReadEvent(s:ResourceScope,e:EventScope){
 return !!e.category&&(e.space_id===s.spaceID||(e.space_id===null&&e.category==='styles'))&&permitted(s,e.category,'read')&&e.required_categories.every(c=>permitted(s,c,'read'));
}
export function readableCategories(s:ResourceScope){return Object.keys(s.permissions??{}).filter(k=>permitted(s,k,'read')).sort();}
export function secretKey(name='SYNC_CURSOR_KEY'){
 const raw=process.env[name];if(!raw||!/^[a-f0-9]{64}$/i.test(raw))throw new AccessError(503,'sync_security_configuration_missing');
 return Buffer.from(raw,'hex');
}
export function seal(value:string,key:Buffer,aad:string){
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(Buffer.from(aad));
 return Buffer.concat([nonce,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
export function unseal(value:string,key:Buffer,aad:string){
 if(!/^[A-Za-z0-9_-]{1,4096}$/.test(value))throw new Error('invalid_token');
 const data=Buffer.from(value,'base64url');if(data.length<29)throw new Error('invalid_token');
 const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(data.subarray(-16));
 return Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString('utf8');
}
function cursorBinding(s:FeedScope){
 return JSON.stringify([s.libraryID,s.spaceID,s.connectionId,s.keyId,Object.entries(s.permissions??{}).sort(([a],[b])=>a.localeCompare(b))]);
}
export function encodeCursor(s:FeedScope,cursor:string,key=secretKey()){parseCursor(cursor);return seal(cursor,key,'feed:'+cursorBinding(s));}
export function decodeCursor(s:FeedScope,token:string,key=secretKey()){
 try{const value=unseal(token,key,'feed:'+cursorBinding(s));parseCursor(value);return value;}catch{throw new AccessError(409,'change_cursor_invalid_or_permissions_changed');}
}
export function webhookSignature(secret:Buffer,timestamp:string,body:string){return createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex');}
export function eventID(libraryID:string,cursor:string){return createHash('sha256').update(libraryID+'\0'+cursor).digest('hex');}
