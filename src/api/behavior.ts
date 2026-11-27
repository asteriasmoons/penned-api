import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AccessError } from '../auth/authorization.js';
import type { PoolClient } from 'pg';
import type {NodeJSON} from '../editor/blocks.js';
export const id=z.string().min(1).max(256);
export const rev=z.string().min(1).max(128);
export const title=z.string().max(4096);
export const obj=z.record(z.string(),z.unknown());
export const node:z.ZodType<NodeJSON>=z.lazy(()=>z.object({type:id,attrs:obj.optional(),content:z.array(node).optional(),marks:z.array(z.object({type:id,attrs:obj.optional()}).strict()).optional(),text:z.string().optional()}).strict());
export const noBody=z.object({}).strict();
export const revision={revision:rev};
export const nullableID=id.nullable();
export const config=z.object({scheduledAt:z.number().finite().nullable().optional(),reminderEnabled:z.boolean().optional(),recurrence:z.object({frequency:z.enum(['daily','weekdays','weekly','monthly','yearly']),interval:z.number().int(),weekdays:z.array(z.number().int()),hour:z.number().int(),minute:z.number().int(),timeZoneID:id,anchor:z.number().finite(),anchorDay:z.number().int().nullable().optional(),anchorMonth:z.number().int().nullable().optional()}).strict().nullable().optional()}).strict();
export const edit=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('insert'),parentID:nullableID,index:z.number().int().nonnegative(),node}).strict(),
 z.object({kind:z.literal('replace'),id,node}).strict(),
 z.object({kind:z.literal('remove'),id}).strict(),
 z.object({kind:z.literal('move'),id,parentID:nullableID,index:z.number().int().nonnegative()}).strict()
]);
export const safetyLimit=1000;
export function parse<T>(schema:z.ZodType<T>,value:unknown):T{const r=schema.safeParse(value);if(!r.success)throw new AccessError(422,'invalid_request_schema');return r.data;}
export function stable(value:unknown):string {
 if(value===null||typeof value!=='object')return JSON.stringify(value)??'null';
 if(Array.isArray(value))return '['+value.map(stable).join(',')+']';
 const r=value as Record<string,unknown>;
 return '{'+Object.keys(r).sort().map(k=>JSON.stringify(k)+':'+stable(r[k])).join(',')+'}';
}
export function fingerprint(value:unknown){return createHash('sha256').update(stable(value)).digest('hex');}
export function rowRevision(row:Record<string,unknown>):string{return row.revision!=null?String(row.revision):fingerprint(JSON.parse(JSON.stringify(row)));}
export function checkRevision(row:Record<string,unknown>,expected:string){if(rowRevision(row)!==expected)throw new AccessError(412,'stale_revision');}
export function withRevision(row:any){return {...row,revision:rowRevision(row)};}
export function selected(value:any,fields?:string){
 if(!fields)return value;
 const keys=fields.split(',');
 if(!keys.length||keys.length>100||keys.some(k=>!/^[A-Za-z][A-Za-z0-9_]*$/.test(k)))throw new AccessError(422,'invalid_fields');
 const pick=(r:any)=>{if(!r||typeof r!=='object'||Array.isArray(r))return r;return Object.fromEntries(Object.entries(r).filter(([k])=>keys.includes(k)));};
 return Array.isArray(value)?value.map(pick):pick(value);
}
export function listResult(rows:any[],q:Record<string,string>,allowed:string[]){
 let data=rows.slice();
 for(const field of allowed){if(q[field]!==undefined)data=data.filter(r=>String(r[field]??'')===q[field]);}
 for(const [query,field,op] of [['createdFrom','createdAt','from'],['createdTo','createdAt','to'],['modifiedFrom','updatedAt','from'],['modifiedTo','updatedAt','to']] as const){
  if(q[query]===undefined)continue;const n=Date.parse(q[query]);if(!Number.isFinite(n))throw new AccessError(422,'invalid_date_filter');
  data=data.filter(r=>{const v=Date.parse(String(r[field]??''));return op==='from'?v>=n:v<=n;});
 }
 if(q.sort){if(!allowed.includes(q.sort)&&!['id','createdAt','updatedAt'].includes(q.sort))throw new AccessError(422,'invalid_sort');const key=q.sort;data.sort((a,b)=>{const x=a[key],y=b[key];const cmp=typeof x==='number'&&typeof y==='number'?x-y:String(x??'').localeCompare(String(y??''));return (q.order==='desc'?-1:1)*cmp||String(a.id??a.documentID??'').localeCompare(String(b.id??b.documentID??''));});}
 if(q.order&&!['asc','desc'].includes(q.order))throw new AccessError(422,'invalid_order');
 const int=(v:string|undefined,fallback:number)=>{if(v===undefined)return fallback;if(!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v)))throw new AccessError(422,'invalid_pagination');return Number(v);};
 const offset=int(q.offset,0),limit=int(q.limit,safetyLimit);
 if(limit<1||limit>safetyLimit)throw new AccessError(422,'invalid_limit');
 const end=offset+limit,hasMore=end<data.length;
 return {data:selected(data.slice(offset,end),q.fields),pagination:{offset,limit,hasMore,nextOffset:hasMore?end:null}};
}
export function acknowledgment(result:any){
 const allowed=['id','documentID','blockID','collectionID','fieldID','viewID','rootDocumentID','revision','occurrenceID','created','deleted','trashed','restored','operationID','status'];
 const safe=Object.fromEntries(Object.entries(result??{}).filter(([k,v])=>allowed.includes(k)&&(v===null||['string','boolean','number'].includes(typeof v))));
 return {status:'success',...safe};
}
export async function idempotent(db:PoolClient,keyID:string,operation:string,key:string|undefined,request:unknown,permissions:unknown,required:boolean,work:()=>Promise<any>){
 if(!key){if(required)throw new AccessError(400,'idempotency_key_required');return work();}
 if(!/^[!-~]{1,128}$/.test(key))throw new AccessError(422,'invalid_idempotency_key');
 const digest=fingerprint(request),grant=fingerprint(permissions);
 await db.query('INSERT INTO api_idempotency(key_id,operation_id,request_key,request_hash,grant_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[keyID,operation,key,digest,grant]);
 const r=(await db.query('SELECT * FROM api_idempotency WHERE key_id=$1 AND operation_id=$2 AND request_key=$3 FOR UPDATE',[keyID,operation,key])).rows[0];
 if(r.request_hash!==digest||r.grant_hash!==grant)throw new AccessError(409,'idempotency_key_conflict');
 if(r.response_json!==null)return r.response_json;
 const result=await work();
 await db.query('UPDATE api_idempotency SET response_json=$4::jsonb WHERE key_id=$1 AND operation_id=$2 AND request_key=$3',[keyID,operation,key,JSON.stringify(result)]);
 return result;
}
