import {newResourceID} from './sync-identities.js';
import {randomUUID,createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {lockSpace,documentRow,requireGrant,assertRevision,type ResourceScope} from './resource-scope.js';
import {replaceMapped,type AssetCopy} from './resource-clone.js';
import type {AccountScope} from './account-service.js';
type Definition={appearance:Record<string,any>;cover?:string|null};
const solid=(color:string)=>({kind:'solid',colorHex:color,secondaryColorHex:color});
const gradient=(colorHex:string,secondaryColorHex:string)=>({kind:'gradient',colorHex,secondaryColorHex});
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const builtIn=[
 {id:'theme-lunarClouds',title:'Lunar Clouds',styleJSON:{appearance:{themeID:'lunarClouds',editorBackground:gradient('#07080A','#2A1D44'),innerPageBackground:solid('#000000'),textColorHex:'#8FE9FF',fontStyle:'rounded'}}},
 {id:'theme-neonCode',title:'Neon Code',styleJSON:{appearance:{themeID:'neonCode',editorBackground:gradient('#041314','#140923'),innerPageBackground:solid('#000000'),textColorHex:'#FFFFFF',fontStyle:'rounded'}}}
];
export function stylePaths(d:Definition){return new Set([d.cover,d.appearance.editorBackground?.imagePath,d.appearance.innerPageBackground?.imagePath].filter((p):p is string=>typeof p==='string'&&p.length>0));}
async function styleRow(db:PoolClient,libraryID:string,id:string){
 const preset=builtIn.find(s=>s.id===id);if(preset)return {...preset,isBuiltIn:true};
 const r=await db.query('SELECT * FROM "documentStyles" WHERE id=$1 AND "libraryID"=$2',[id,libraryID]);
 if(!r.rowCount)throw new AccessError(404,'style_not_found');return {...r.rows[0],isBuiltIn:false};
}
export async function listStyles(db:PoolClient,s:ResourceScope){requireGrant(s,'styles','read');return [...(await db.query('SELECT * FROM "documentStyles" WHERE "libraryID"=$1 ORDER BY "createdAt" DESC,id',[s.libraryID])).rows.map(x=>({...x,isBuiltIn:false})),...builtIn.map(x=>({...x,isBuiltIn:true}))];}
export async function getStyle(db:PoolClient,s:ResourceScope,id:string){requireGrant(s,'styles','read');return styleRow(db,s.libraryID,id);}
export async function styleAssets(db:PoolClient,s:ResourceScope,id:string){
 const row=await getStyle(db,s,id);const paths=Array.from(stylePaths(row.styleJSON));
 return (await db.query("SELECT relative_path,content_type,byte_count FROM storage_objects WHERE library_id=$1 AND relative_path=ANY($2::text[]) AND state='ready'",[s.libraryID,paths])).rows;
}
export async function applyStyle(db:PoolClient,s:ResourceScope,styleID:string,documentID:string,revision:string,copyAssets?:AssetCopy){
 requireGrant(s,'styles','read');requireGrant(s,'documents','write');await lockSpace(db,s);const row=await documentRow(db,s,documentID,false,true);assertRevision(row,revision);
 const style=await styleRow(db,s.libraryID,styleID);let definition=structuredClone(style.styleJSON) as Definition;const paths=stylePaths(definition);
 if(paths.size){if(!copyAssets)throw new AccessError(503,'style_asset_copy_service_required');const map=await copyAssets(db,s,styleID,documentID,paths,'style');for(const p of paths)if(!map.has(p))throw new AccessError(409,'incomplete_style_asset_copy');definition=replaceMapped(definition,map);}
 return (await db.query('UPDATE documents SET cover=$2,"appearanceJSON"=$3::jsonb,revision=revision+1,"updatedAt"=now() WHERE id=$1 RETURNING id,revision',[documentID,definition.cover??null,JSON.stringify(definition.appearance)])).rows[0];
}
// These functions accept native session scope only and are not exposed to integration keys.
async function nativeLibrary(db:PoolClient,s:AccountScope){
 const r=await db.query('SELECT id FROM libraries WHERE id=$1 AND "ownerKey"=$2',[s.libraryID,s.ownerKey]);if(!r.rowCount)throw new AccessError(404,'library_not_found');
}
export async function saveNativeStyle(db:PoolClient,s:AccountScope,title:string,definition:Definition,ownedImages:Map<string,string>=new Map(),internalID?:string){
 await nativeLibrary(db,s);if(!title.trim())throw new AccessError(422,'invalid_style_name');
 const paths=stylePaths(definition);for(const p of paths)if(!ownedImages.has(p))throw new AccessError(503,'style_asset_copy_service_required');
 const copy=replaceMapped(definition,ownedImages) as Definition,id=internalID??newResourceID();
 const digests=new Map<string,string>();for(const p of stylePaths(copy)){const r=await db.query("SELECT sha256 FROM storage_objects WHERE library_id=$1 AND relative_path=$2 AND state='ready'",[s.libraryID,p]);if(!r.rowCount)throw new AccessError(422,'invalid_style_asset');digests.set(p,r.rows[0].sha256);}
 await db.query('INSERT INTO "documentStyles"(id,"libraryID",title,"styleJSON",fingerprint,"createdAt","updatedAt") VALUES($1,$2,$3,$4::jsonb,$5,now(),now())',[id,s.libraryID,title.trim(),JSON.stringify(copy),hash(replaceMapped(copy,digests))]);return {id};
}
export async function renameNativeStyle(db:PoolClient,s:AccountScope,id:string,title:string){
 await nativeLibrary(db,s);if(id.startsWith('theme-'))throw new AccessError(403,'immutable_style');if(!title.trim())throw new AccessError(422,'invalid_style_name');
 const r=await db.query('UPDATE "documentStyles" SET title=$3,"updatedAt"=now() WHERE id=$1 AND "libraryID"=$2 RETURNING id',[id,s.libraryID,title.trim()]);if(!r.rowCount)throw new AccessError(404,'style_not_found');return {id};
}
export async function deleteNativeStyle(db:PoolClient,s:AccountScope,id:string){
 await nativeLibrary(db,s);if(id.startsWith('theme-'))throw new AccessError(403,'immutable_style');const row=await styleRow(db,s.libraryID,id);
 await db.query('DELETE FROM "documentStyles" WHERE id=$1 AND "libraryID"=$2',[id,s.libraryID]);return {id,unreferencedAssetCandidates:Array.from(stylePaths(row.styleJSON))};
}
