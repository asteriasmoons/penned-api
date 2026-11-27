import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {requiredReleaseFiles,assertCompleteReleaseHashes} from '../scripts/release-integrity.mjs';
test('approval must bind all backend source, migrations, workflow and runtime scripts',()=>{
 const dir=mkdtempSync(join(tmpdir(),'penned-release-test-'));
 try{
  for(const p of ['src','scripts','tests','database','deployment/migrations','deployment/railway','.github/workflows'])mkdirSync(join(dir,p),{recursive:true});
  const files=['package.json','package-lock.json','tsconfig.json','src/server.ts','src/new-module.ts','scripts/release-check.mjs','tests/security.test.mjs','database/schema.review.sql','deployment/migrations/manifest.json','deployment/profiles.json','deployment/infrastructure.json','deployment/railway/railway.review.ts','.github/workflows/verify.yml'];
  for(const p of files)writeFileSync(join(dir,p),'fixture');
  writeFileSync(join(dir,'deployment/release-approval.json'),'{}');
  const required=requiredReleaseFiles(dir);assert.deepEqual(required,[...files].sort());
  const hashes=Object.fromEntries(required.map(p=>[p,'a'.repeat(64)]));
  assert.doesNotThrow(()=>assertCompleteReleaseHashes(dir,hashes));
  delete hashes['src/new-module.ts'];
  assert.throws(()=>assertCompleteReleaseHashes(dir,hashes),/Incomplete/);
  assert.throws(()=>assertCompleteReleaseHashes(dir,{...hashes,'src/new-module.ts':'invalid'}));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
