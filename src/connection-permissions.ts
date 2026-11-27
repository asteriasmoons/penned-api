import { readFileSync } from 'node:fs';
import { AccessError } from './auth/authorization.js';
type Mode='read'|'write'|'read_write';
export type Grants=Record<string,Mode>;
const contract=JSON.parse(readFileSync(new URL('./auth/permissions.json',import.meta.url),'utf8')) as {categories:Record<string,Mode[]>;dependencies:Record<string,string[]>};
export function can(grants:Grants,category:string,action:'read'|'write') {
 return Object.hasOwn(grants,category)&&(grants[category]===action||grants[category]==='read_write');
}
export function permissionCatalog(){return contract;}
export function normalizeGrants(input:Record<string,unknown>):Grants {
 const result:Grants=Object.create(null);
 for(const [category,mode] of Object.entries(input)) {
  if(!Object.hasOwn(contract.categories,category)||!contract.categories[category].includes(mode as Mode)) throw new AccessError(422,'invalid_permission');
  result[category]=mode as Mode;
 }
 let changed=true;
 while(changed){
  changed=false;
  for(const [category,mode] of Object.entries(result)) for(const parent of contract.dependencies[category]??[]) {
   const previous=result[parent];
   const next=previous&&previous!==mode?'read_write':mode;
   if(!contract.categories[parent]?.includes(next)) throw new AccessError(422,'invalid_dependency');
   if(previous!==next){result[parent]=next;changed=true;}
  }
 }
 return Object.fromEntries(Object.entries(result).sort(([a],[b])=>a.localeCompare(b)));
}
export function confirmedGrants(input:Record<string,unknown>):Grants {
 const expanded=normalizeGrants(input);
 // Clients show the dependency preview before saving; server never silently widens privileges.
 if(Object.keys(expanded).length!==Object.keys(input).length||Object.entries(expanded).some(([k,v])=>input[k]!==v)) throw new AccessError(422,'permission_dependencies_required');
 return expanded;
}
