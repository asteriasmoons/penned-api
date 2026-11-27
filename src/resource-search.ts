import type {PoolClient} from 'pg';
import {AccessError} from './auth/authorization.js';
import {permitted,requireGrant,type ResourceScope} from './resource-scope.js';
import {indexBlocks,type NodeJSON} from './editor/blocks.js';
import {walk} from './resource-content.js';
type Match={type:string;id:string;documentID?:string;blockID?:string;title?:string;snippet?:string};
const plain=(n:NodeJSON)=>{const out:string[]=[];walk(n,x=>{if(x.text)out.push(x.text);if(x.type==='inlineTag'&&typeof x.attrs?.name==='string')out.push('#'+x.attrs.name);});return out.join(' ');};
export async function searchResources(db:PoolClient,s:ResourceScope,query:string,after:string|null=null,limit=50,exact=false){
 requireGrant(s,'search','read');const q=query.trim();if(!q||q.length>256)throw new AccessError(422,'invalid_search');
 const needle=q.toLowerCase(),results:Match[]=[];
 const matches=(value:unknown)=>typeof value==='string'&&(exact?value===q:value.toLowerCase().includes(needle));
 const cap=10000;
 // Filter authorized resources before snippets, counts and pagination. IDs are also searchable.
 if(permitted(s,'documents','read')){
  const rows=await db.query('SELECT id,title,subtitle,"plainText","tipTapJSON" FROM documents WHERE "spaceID"=$1 AND NOT "isTrashed" AND NOT "isArchived" AND "templateID" IS NULL ORDER BY id LIMIT $2',[s.spaceID,cap+1]);
  if(rows.rows.length>cap)throw new AccessError(503,'search_index_required');
  for(const d of rows.rows){
   if(matches(d.id)||(!exact&&(matches(d.title)||matches(d.subtitle)))||(!exact&&permitted(s,'blocks','read')&&matches(d.plainText)))results.push({type:'document',id:d.id,documentID:d.id,title:d.title});
   if(permitted(s,'blocks','read'))for(const b of indexBlocks(d.tipTapJSON)){
    const node=b.path.reduce((n,i)=>n.content![i],d.tipTapJSON as NodeJSON);const value=plain(node);
    if(matches(b.id)||(!exact&&matches(value)))results.push({type:'block',id:b.id,documentID:d.id,blockID:b.id,snippet:value.slice(0,180)});
   }
  }
 }
 const sources=[
  {grant:'folders',type:'folder',sql:'SELECT id,title FROM folders WHERE "spaceID"=$1',value:'title'},
  {grant:'templates',type:'template',sql:'SELECT id,title FROM templates WHERE "spaceID"=$1',value:'title'},
  {grant:'attachments',type:'attachment',sql:'SELECT a.id,a."documentID",a."originalFileName" AS title FROM attachments a JOIN documents d ON d.id=a."documentID" LEFT JOIN attachment_lifecycle l ON l.attachment_id=a.id WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" AND l.deleted_at IS NULL',value:'title'},
  {grant:'collections',type:'collection',sql:'SELECT c.id,c."documentID",c.name AS title FROM collections c JOIN documents d ON d.id=c."documentID" WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived"',value:'title'},
  {grant:'collections',type:'collectionEntry',sql:'SELECT d.id,d.id AS "documentID",d.title,coalesce(string_agg(v."valueJSON"::text,\' \'),\'\') AS searchable FROM "collectionEntries" e JOIN documents d ON d.id=e."documentID" LEFT JOIN "collectionValues" v ON v."documentID"=d.id WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" GROUP BY d.id',value:'title'},
  {grant:'tags',type:'tag',sql:'SELECT DISTINCT t.id,t.name AS title FROM "documentTagRecords" t JOIN "documentTagOccurrences" o ON o."tagID"=t.id JOIN documents d ON d.id=o."documentID" WHERE t."spaceID"=$1 AND d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived"',value:'title'}
 ];
 for(const source of sources){
  if(!permitted(s,source.grant,'read'))continue;
  const sql=source.grant==='attachments'?source.sql+(!permitted(s,'templates','read')?' AND d.\"templateID\" IS NULL':'')+(!permitted(s,'daily_notes','read')?' AND d.\"dailyNoteDate\" IS NULL':''):source.sql;
  const rows=await db.query('SELECT * FROM ('+sql+') AS found ORDER BY id LIMIT $2',[s.spaceID,cap+1]);
  if(rows.rows.length>cap)throw new AccessError(503,'search_index_required');
  for(const r of rows.rows)if(matches(r.id)||(!exact&&(matches(r[source.value])||matches(r.searchable))))results.push({type:source.type,id:r.id,documentID:r.documentID,title:r.title});
 }
 if(permitted(s,'tasks','read')){
  const rows=await db.query('SELECT t.id,t."blockID",t."documentID",d."tipTapJSON" FROM "documentTasks" t JOIN documents d ON d.id=t."documentID" WHERE d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" ORDER BY t.id LIMIT $2',[s.spaceID,cap+1]);
  if(rows.rows.length>cap)throw new AccessError(503,'search_index_required');
  for(const r of rows.rows){const block=indexBlocks(r.tipTapJSON).find(b=>b.id===r.blockID);if(!block)continue;const value=plain(block.path.reduce((n,i)=>n.content![i],r.tipTapJSON as NodeJSON));if(matches(r.id)||matches(r.blockID)||(!exact&&matches(value)))results.push({type:'task',id:r.id,documentID:r.documentID,blockID:r.blockID,title:value.slice(0,180)});}
 }
 const key=(m:Match)=>JSON.stringify([m.type,m.documentID??'',m.id]);
 results.sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
 const filtered=results.filter(m=>after===null||key(m)>after),n=Math.max(1,Math.min(1000,limit)),data=filtered.slice(0,n);
 return {data,nextCursor:filtered.length>n?key(data[n-1]):null,hasMore:filtered.length>n};
}
export async function resolveID(db:PoolClient,s:ResourceScope,id:string){return searchResources(db,s,id,null,1000,true);}
export async function listTags(db:PoolClient,s:ResourceScope,name?:string){
 requireGrant(s,'tags','read');requireGrant(s,'documents','read');requireGrant(s,'blocks','read');
 return (await db.query('SELECT t.id,t.name,t."normalizedName",o."documentID",o."blockID",o."occurrenceID",b."runsJSON" FROM "documentTagRecords" t JOIN "documentTagOccurrences" o ON o."tagID"=t.id JOIN "taggedBlocks" b ON b."documentID"=o."documentID" AND b."blockID"=o."blockID" JOIN documents d ON d.id=o."documentID" WHERE t."spaceID"=$1 AND d."spaceID"=$1 AND NOT d."isTrashed" AND NOT d."isArchived" AND ($2::text IS NULL OR t."normalizedName"=$2) ORDER BY t.name,o."documentID",b.ordinal',[s.spaceID,name?.trim().replace(/^#/,'').normalize('NFC').toUpperCase().toLowerCase().normalize('NFC')??null])).rows;
}
