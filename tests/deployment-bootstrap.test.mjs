import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,cpSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {requiredReleaseFiles} from '../scripts/release-integrity.mjs';
import {waitForSchema} from '../scripts/wait-for-schema.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
test('worker waits for initial schema without running migrations and fails after bounded attempts',async()=>{
 let attempts=0,pauses=0;
 await waitForSchema(async()=>{if(++attempts<3)throw new Error('not ready');},{attempts:4,pause:async()=>{pauses++;}});
 assert.equal(attempts,3);assert.equal(pauses,2);
 let failures=0;
 await assert.rejects(waitForSchema(async()=>{failures++;throw new Error('not ready');},{attempts:2,pause:async()=>{}}),/not ready/i);
 assert.equal(failures,2);
});
test('bootstrap approval permits only infrastructure readiness, rejects missing approval, altered bytes and enabled native flags',()=>{
 const dir=mkdtempSync(join(tmpdir(),'penned-bootstrap-'));
 try{
  for(const n of ['src','scripts','tests','database','deployment','.github','package.json','package-lock.json','tsconfig.json'])cpSync(join(root,n),join(dir,n),{recursive:true});
  const json=n=>JSON.parse(readFileSync(join(dir,n),'utf8'));
  const save=(n,v)=>writeFileSync(join(dir,n),JSON.stringify(v,null,2)+'\n');
  const profile=json('deployment/profiles.json').bootstrap;
  assert.ok(profile);
  assert.deepEqual(Object.entries(profile).filter(([,v])=>v==='true').map(([k])=>k),['INFRASTRUCTURE_READY_REQUIRED']);
  const run=extra=>spawnSync(process.execPath,[join(dir,'scripts/release-check.mjs'),'--environment'],{encoding:'utf8',env:{...profile,...extra}});
  save('deployment/release-approval.json',{approved:false});assert.notEqual(run({}).status,0);
  // This fixture exercises the infrastructure-only profile, not the Connect release.
  save('src/api/routes.json',json('src/api/routes.json').map(r=>({...r,register:false})));
  save('src/auth/policies.json',Object.fromEntries(Object.entries(json('src/auth/policies.json')).map(([id,p])=>[id,{...p,enabled:false}])));
  save('deployment/migrations/manifest.json',{...json('deployment/migrations/manifest.json'),approved:true});
  const sha256=Object.fromEntries(requiredReleaseFiles(dir).map(n=>[n,createHash('sha256').update(readFileSync(join(dir,n))).digest('hex')]));
  save('deployment/release-approval.json',{approved:true,profile:'bootstrap',releaseID:'test-only',verifiedAt:'2026-01-01T00:00:00Z',sha256});
  const ok=run({});assert.equal(ok.status,0,ok.stderr);
  assert.notEqual(run({ACCOUNT_ENABLED:'true'}).status,0);
  const account=json('deployment/profiles.json').account;
  save('deployment/release-approval.json',{approved:true,profile:'account',releaseID:'test-account',verifiedAt:'2026-01-01T00:00:00Z',sha256});
  assert.equal(run(account).status,0);
  assert.notEqual(run({...account,NATIVE_SYNC_ENABLED:'true'}).status,0);
  assert.notEqual(run({...account,CONNECT_ENABLED:'true'}).status,0);
  writeFileSync(join(dir,'deployment/railway/Dockerfile.worker'),'tampered');
  assert.notEqual(run(account).status,0);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('account-only profile enables accounts and strict readiness, never native sync or Connect',()=>{
 const profile=JSON.parse(readFileSync(join(root,'deployment/profiles.json'),'utf8')).account;
 assert.ok(profile);
 assert.deepEqual(Object.entries(profile).filter(([,v])=>v==='true').map(([k])=>k).sort(),['ACCOUNT_ENABLED','INFRASTRUCTURE_READY_REQUIRED']);
});
