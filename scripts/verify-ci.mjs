import {readFileSync} from 'node:fs';
import {checkedRelease} from './release-check.mjs';
import {loadMigrationPlan} from './migration-core.mjs';
import {fileURLToPath} from 'node:url';
const json=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
const approval=json('deployment/release-approval.json');
const manifest=json('deployment/migrations/manifest.json');
loadMigrationPlan(fileURLToPath(new URL('../',import.meta.url)),manifest);
if(approval.approved===true){
 checkedRelease();
 console.log('Approved artifact gate passed');
}else{
 const routes=json('src/api/routes.json'),policies=json('src/auth/policies.json'),profiles=json('deployment/profiles.json');
 if(approval.approved!==false||manifest.approved!==false||routes.some(r=>r.register!==false)||Object.values(policies).some(p=>p.enabled!==false)||Object.values(profiles.review).some(v=>v!=='false'))throw new Error('Review artifact contains enabled operations or flags');
 console.log('Review build validated; Railway pre-deploy still rejects this unapproved release');
}
