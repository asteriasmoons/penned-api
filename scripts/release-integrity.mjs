import {existsSync,lstatSync,readdirSync} from 'node:fs';
import {join,relative,sep} from 'node:path';
export function requiredReleaseFiles(root){
 const result=[];
 const walk=path=>{
  const absolute=join(root,path);
  if(!existsSync(absolute))throw new Error('Missing release input: '+path);
  const st=lstatSync(absolute);
  if(st.isSymbolicLink())throw new Error('Symlink in release inputs: '+path);
  if(st.isDirectory())for(const name of readdirSync(absolute).sort())walk(join(path,name));
  else if(st.isFile())result.push(relative(root,absolute).split(sep).join('/'));
  else throw new Error('Unsupported release input: '+path);
 };
 for(const path of ['package.json','package-lock.json','tsconfig.json','src','scripts','tests','database','deployment/migrations','deployment/profiles.json','deployment/infrastructure.json','deployment/railway','.github/workflows'])walk(path);
 return result.sort();
}
export function assertCompleteReleaseHashes(root,hashes){
 if(!hashes||typeof hashes!=='object'||Array.isArray(hashes)||requiredReleaseFiles(root).some(path=>!Object.hasOwn(hashes,path)))throw new Error('Incomplete approval hashes');
 for(const [path,digest] of Object.entries(hashes))if(!/^[a-f0-9]{64}$/.test(digest)||path.split('/').some(s=>!s||s==='.'||s==='..')||path.includes('\\'))throw new Error('Invalid approval hash entry');
}
