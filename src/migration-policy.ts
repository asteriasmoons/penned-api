import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {z} from 'zod';
import {AccessError} from './auth/authorization.js';
import {stable} from './api/behavior.js';
export type TableDefinition={keys:string[];types:Record<string,string>};
export const migrationTables=JSON.parse(readFileSync(new URL('./migration-schema.json',import.meta.url),'utf8')) as Record<string,TableDefinition>;
export const rowSchema=z.object({resource:z.string(),key:z.record(z.string(),z.string().min(1).max(256)),changedAt:z.string().datetime({offset:true}),deleted:z.boolean(),payload:z.record(z.string(),z.unknown()).nullable(),baseRevision:z.string().regex(/^(0|[1-9][0-9]{0,18})$/).optional()}).strict();
export type MigrationRow=z.infer<typeof rowSchema>;
export const manifestSchema=z.object({rows:z.number().int().min(0).max(1000000),assets:z.number().int().min(0).max(1000000),digest:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
export type Manifest=z.infer<typeof manifestSchema>;
export const assetSchema=z.object({path:z.string().min(1).max(255).refine(s=>s!=='.'&&s!=='..'&&!/[\/\\\x00-\x1f\x7f]/.test(s)),sha256:z.string().regex(/^[0-9a-f]{64}$/),bytes:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}).strict();
export type MigrationAsset=z.infer<typeof assetSchema>;
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
export function decodeMigrationRow(encoded:Buffer):{name:string;row:MigrationRow;definition:TableDefinition;encoded:Buffer}{
 if(encoded.length>8*1024*1024)throw new AccessError(413,'migration_record_too_large');
 let raw:unknown;try{raw=JSON.parse(encoded.toString('utf8'));}catch{throw new AccessError(422,'migration_invalid_record');}
 const r=rowSchema.safeParse(raw);if(!r.success)throw new AccessError(422,'migration_invalid_record');
 const row=r.data,definition=Object.hasOwn(migrationTables,row.resource)?migrationTables[row.resource]:undefined;
 if(!definition||stable(Object.keys(row.key).sort())!==stable([...definition.keys].sort()))throw new AccessError(422,'migration_invalid_identity');
 const optionalColumn=(k:string)=>row.resource==='folders'&&k==='pinnedDocumentIDsJSON';
 if(row.deleted?row.payload!==null:!row.payload||Object.keys(row.payload).some(k=>!Object.hasOwn(definition.types,k))||Object.keys(definition.types).some(k=>!optionalColumn(k)&&!Object.hasOwn(row.payload!,k))||definition.keys.some(k=>row.payload![k]!==row.key[k]))throw new AccessError(422,'migration_invalid_payload');
 if(!row.deleted&&row.resource==='folders'&&row.payload?.pinnedDocumentIDsJSON!=null){
  const value=row.payload.pinnedDocumentIDsJSON;
  let pins:unknown;try{pins=typeof value==='string'?JSON.parse(value):null;}catch{throw new AccessError(422,'migration_invalid_payload');}
  if(!Array.isArray(pins)||pins.length>2||pins.some(id=>typeof id!=='string'||!id.trim()||id.length>256)||new Set(pins).size!==pins.length)throw new AccessError(422,'migration_invalid_payload');
 }
 return {name:row.resource+':'+stable(row.key),row,definition,encoded};
}
export function migrationManifest(rows:{name:string;encoded:Buffer}[],assets:{name:string;encoded:Buffer}[]):Manifest{
 const hash=createHash('sha256');
 const add=(kind:string,items:{name:string;encoded:Buffer}[])=>{
  for(const item of [...items].sort((a,b)=>Buffer.compare(Buffer.from(a.name),Buffer.from(b.name))))hash.update(kind+' '+item.encoded.length+' '+sha(item.encoded)+'\n');
 };
 add('R',rows);add('A',assets);return {rows:rows.length,assets:assets.length,digest:hash.digest('hex')};
}
export function chooseMigrationVersion(incoming:string,current:string|undefined,tombstone:boolean){return !tombstone&&(!current||Date.parse(incoming)>Date.parse(current));}
export const quote=(identifier:string)=>'"'+identifier.replace(/"/g,'""')+'"';
