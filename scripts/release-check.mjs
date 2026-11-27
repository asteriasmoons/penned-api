import {readFileSync,existsSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertCompleteReleaseHashes} from './release-integrity.mjs';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const json=path=>JSON.parse(readFileSync(resolve(root,path),'utf8'));
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
export function checkedRelease(){
 const approval=json('deployment/release-approval.json');
 if(approval.approved!==true||!['bootstrap','account','native','connect'].includes(approval.profile)||typeof approval.releaseID!=='string'||!approval.releaseID||typeof approval.verifiedAt!=='string'||!Number.isFinite(Date.parse(approval.verifiedAt)))throw new Error('Release has not been explicitly verified and approved');
 if(!existsSync(resolve(root,'package-lock.json')))throw new Error('Verified dependency lockfile required');
 assertCompleteReleaseHashes(root,approval.sha256);
 for(const [name,digest] of Object.entries(approval.sha256)){
  const path=resolve(root,name),rel=relative(root,path);
  if(rel.startsWith('..')||isAbsolute(rel)||!existsSync(path)||sha(path)!==digest)throw new Error('Release artifact differs from approved bytes');
 }
 const profiles=json('deployment/profiles.json'),profile=profiles[approval.profile];
 if(!profile||['bootstrap','account'].includes(approval.profile)&&Object.entries(profile).some(([k,v])=>v!==(k==='INFRASTRUCTURE_READY_REQUIRED'||k==='ACCOUNT_ENABLED'&&approval.profile==='account'?'true':'false')))throw new Error('Invalid infrastructure/account release profile');
 const routes=json('src/api/routes.json'),policies=json('src/auth/policies.json');
 const connect=approval.profile==='connect';
 for(const route of routes){
  if(route.register&&!connect)throw new Error('Native release contains enabled public routes');
  if(route.register&&(!policies[route.operationId]?.enabled||policies[route.operationId]?.availability==='native_only'))throw new Error('Public route and policy mismatch');
  if(policies[route.operationId]?.enabled&&!route.register)throw new Error('Policy and route registration mismatch');
 }
 if(process.argv.includes('--environment')){
  for(const [k,v] of Object.entries(profile)){
   if(k==='NATIVE_MIGRATION_ENABLED'){
    if(!['true','false'].includes(process.env[k]??'')||process.env[k]==='true'&&v!=='true')throw new Error('Migration flag not approved');
   }else if((process.env[k]??'false')!==v)throw new Error('Release profile differs from deployed variables: '+k);
  }
 }
 const manifest=json('deployment/migrations/manifest.json');
 if(manifest.approved!==true||!Array.isArray(manifest.migrations)||!manifest.migrations.length)throw new Error('No approved database migration manifest');
 const names=manifest.migrations.map(m=>m.file);
 if(new Set(names).size!==names.length||names.some((name,index)=>index>0&&names[index-1]>=name))throw new Error('Migration manifest must be uniquely ordered');
 for(const m of manifest.migrations){
  if(!/^[0-9]{4}_[a-z0-9_-]+\.sql$/.test(m.file)||!approval.sha256['deployment/migrations/'+m.file]||sha(resolve(root,'deployment/migrations',m.file))!==m.sha256)throw new Error('Migration not covered by release approval');
 }
 return {root,approval,manifest};
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{checkedRelease();console.log('Approved release artifacts verified');}catch(e){console.error(e.message);process.exitCode=1;}
}
