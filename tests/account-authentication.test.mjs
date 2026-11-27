import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from 'jose';
import {createAppleChallenge,verifyApple,verifyEmail,sha256} from '../dist/account-identity.js';
import {accountLogin,requireAccount,renewSession,profile,updateProfile,listDevices,revokeDevice,deactivateAccount} from '../dist/account-service.js';
const ios='im.lystaria.Vellix',mac='im.lystaria.PennedMac',issuer='https://appleid.apple.com';
test('Apple accepts only explicit native audiences and verifies signature, issuer, expiry and single-use nonce',async()=>{
 process.env.APPLE_CLIENT_ID=ios;process.env.APPLE_SIGN_IN_AUDIENCES=ios+','+mac;
 const db=new PGlite();try{
 await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
 const {privateKey,publicKey}=await generateKeyPair('RS256');
 const jwk=await exportJWK(publicKey);jwk.kid='fixture';
 const keys=createLocalJWKSet({keys:[jwk]});
 const issue=(aud,nonce,overrides={})=>new SignJWT({nonce,email:'fixture@example.invalid',email_verified:true,...overrides}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuer(issuer).setSubject('fixture-user').setAudience(aud).setIssuedAt().setExpirationTime('3m').sign(privateKey);
 const a=await db.transaction(createAppleChallenge);
 const first=await db.transaction(async tx=>verifyApple(tx,await issue(ios,a.nonce),a.challengeId,keys));
 assert.equal(first.ownerKey,'apple:fixture-user');
 await assert.rejects(db.transaction(async tx=>verifyApple(tx,await issue(ios,a.nonce),a.challengeId,keys)),{code:'invalid_apple_challenge'});
 const hashed=await db.transaction(tx=>createAppleChallenge(tx,'sha256'));
 await assert.rejects(db.transaction(async tx=>verifyApple(tx,await issue(ios,hashed.nonce),hashed.challengeId,keys)),{code:'invalid_apple_challenge'});
 assert.equal((await db.transaction(async tx=>verifyApple(tx,await issue(ios,sha256(hashed.nonce)),hashed.challengeId,keys))).ownerKey,first.ownerKey);
 await assert.rejects(db.transaction(async tx=>verifyApple(tx,await issue(ios,sha256(hashed.nonce)),hashed.challengeId,keys)),{code:'invalid_apple_challenge'});
 const b=await db.transaction(createAppleChallenge);
 await assert.rejects(db.transaction(async tx=>verifyApple(tx,await issue('im.other.app',b.nonce),b.challengeId,keys)),{code:'invalid_apple_identity'});
 await assert.rejects(db.transaction(async tx=>verifyApple(tx,await issue(mac,'incorrect'),b.challengeId,keys)),{code:'invalid_apple_challenge'});
 const second=await db.transaction(async tx=>verifyApple(tx,await issue(mac,b.nonce),b.challengeId,keys));
 assert.equal(second.ownerKey,first.ownerKey);
 const forged=await generateKeyPair('RS256');
 const forgedToken=await new SignJWT({nonce:b.nonce}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuer(issuer).setSubject('fixture-user').setAudience(ios).setIssuedAt().setExpirationTime('3m').sign(forged.privateKey);
 await assert.rejects(db.transaction(tx=>verifyApple(tx,forgedToken,b.challengeId,keys)),{code:'invalid_apple_identity'});
 const c=await db.transaction(createAppleChallenge);
 await db.query("UPDATE apple_login_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",[c.challengeId]);
 await assert.rejects(db.transaction(async tx=>verifyApple(tx,await issue(mac,c.nonce),c.challengeId,keys)),{code:'invalid_apple_challenge'});
 const d=await db.transaction(createAppleChallenge);
 const bad=await new SignJWT({nonce:d.nonce}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuer('https://other.example.invalid').setSubject('fixture-user').setAudience(ios).setIssuedAt().setExpirationTime('3m').sign(privateKey);
 await assert.rejects(db.transaction(tx=>verifyApple(tx,bad,d.challengeId,keys)),{code:'invalid_apple_identity'});
 const expired=await new SignJWT({nonce:d.nonce}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuer(issuer).setSubject('fixture-user').setAudience(ios).setIssuedAt(Math.floor(Date.now()/1000)-600).setExpirationTime(Math.floor(Date.now()/1000)-300).sign(privateKey);
 await assert.rejects(db.transaction(tx=>verifyApple(tx,expired,d.challengeId,keys)),{code:'invalid_apple_identity'});
 }finally{await db.close();}
});
test('Supabase accepts only a confirmed nonanonymous email identity from the configured origin and rejects linked identities and provider failure',async()=>{
 process.env.SUPABASE_URL='https://example.supabase.co';process.env.SUPABASE_PUBLISHABLE_KEY='sb_publishable_fixture';
 const user={id:'10000000-0000-4000-8000-000000000001',email:'fixture@example.invalid',email_confirmed_at:'2026-01-01',is_anonymous:false,app_metadata:{provider:'email',providers:['email']}};
 const good=async(url,options)=>{assert.equal(String(url),'https://example.supabase.co/auth/v1/user');assert.equal(options.headers.Authorization,'Bearer fixture');assert.equal(options.headers.apikey,'sb_publishable_fixture');assert.equal(options.redirect,'error');return Response.json(user);};
 assert.equal((await verifyEmail('fixture',good)).ownerKey,'supabase:https://example.supabase.co:'+user.id);
 for(const bad of [{...user,is_anonymous:true},{...user,email_confirmed_at:null},{...user,app_metadata:{provider:'email',providers:['email','google']}}])await assert.rejects(verifyEmail('fixture',async()=>Response.json(bad)),e=>e.status===401);
 await assert.rejects(verifyEmail('fixture',async()=>new Response('',{status:401})),{code:'invalid_email_identity'});
 await assert.rejects(verifyEmail('fixture',async()=>new Response('',{status:503})),e=>e.status===503);
 await assert.rejects(verifyEmail('fixture',async()=>{throw new Error('network');}),e=>e.status===503);
 await assert.rejects(verifyEmail('fixture',async()=>new Response('invalid json',{status:200})),e=>e.status===503);
});
test('same verified identity persists across devices; separate identity cannot inspect or revoke another device; access expiry, renewal, revocation and recovery enforce ownership',async()=>{
 const db=new PGlite();try{
 await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
 const tx=work=>db.transaction(work);
 const identity={provider:'apple',issuer,subject:'fixture-user',ownerKey:'apple:fixture-user',email:'same@example.invalid'};
 const a=await tx(db=>accountLogin(db,identity,{platform:'ios'}));
 const b=await tx(db=>accountLogin(db,identity,{platform:'macos'}));
 const c=await tx(db=>accountLogin(db,{...identity,subject:'other',ownerKey:'apple:other'},{platform:'ipados'}));
 assert.equal(a.libraryID,b.libraryID);assert.notEqual(a.libraryID,c.libraryID);
 const scope=s=>tx(db=>requireAccount(db,'Bearer '+s.accessToken));
 const sa=await scope(a),sc=await scope(c);
 assert.equal((await tx(db=>listDevices(db,sa))).length,2);
 assert.equal((await tx(db=>listDevices(db,sc))).length,1);
 await assert.rejects(tx(db=>revokeDevice(db,sc,a.deviceID)),{code:'device_not_found'});
 await tx(db=>updateProfile(db,sa,{displayName:'Fixture',preferences:{theme:'dark'}}));
 assert.equal((await tx(db=>profile(db,sa))).displayName,'Fixture');
 assert.equal((await tx(db=>profile(db,sc))).displayName,null);
 assert.equal((await db.query('SELECT token_digest,refresh_digest FROM account_sessions WHERE device_id=$1',[a.deviceID])).rows[0].token_digest,sha256(a.accessToken));
 await db.query("UPDATE account_sessions SET expires_at=now()-interval '1 second' WHERE device_id=$1",[a.deviceID]);
 await assert.rejects(scope(a),{code:'invalid_session'});
 const rotated=await tx(db=>renewSession(db,a.refreshToken));
 assert.notEqual(rotated.accessToken,a.accessToken);assert.equal((await scope({...a,...rotated})).ownerKey,sa.ownerKey);
 await tx(db=>revokeDevice(db,sa,b.deviceID));
 await assert.rejects(scope(b),{code:'invalid_session'});
 await assert.rejects(tx(db=>renewSession(db,b.refreshToken)),{code:'invalid_session'});
 await tx(db=>deactivateAccount(db,sa));
 await assert.rejects(scope({...a,...rotated}),{code:'invalid_session'});
 await assert.rejects(tx(db=>accountLogin(db,identity,{platform:'ios'})),{code:'account_pending_deletion'});
 const recovered=await tx(db=>accountLogin(db,identity,{platform:'ios'},true));
 assert.equal(recovered.libraryID,a.libraryID);
 assert.equal((await scope(recovered)).ownerKey,sa.ownerKey);
 }finally{await db.close();}
});

test('native account HTTP routes reject anonymous access, create verified fixtures, isolate devices and invalidate signed-out sessions',async()=>{
 const Fastify=(await import('fastify')).default;
 process.env.APP_STORE_PRODUCT_ENTITLEMENTS='{}';
 const {registerAccountRoutes}=await import('../dist/account-routes.js');
 const {AccessError}=await import('../dist/auth/authorization.js');
 const db=new PGlite(),app=Fastify({logger:false});
 try{
 await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
 let tail=Promise.resolve();const run=work=>{const n=tail.then(()=>db.transaction(work));tail=n.catch(()=>{});return n;};
 const verify=async token=>{if(!['first','second'].includes(token))throw new AccessError(401,'invalid_email_identity');return {provider:'supabase',issuer:'https://example.supabase.co/auth/v1',subject:token,ownerKey:'supabase:https://example.supabase.co:'+token,email:'fixture@example.invalid'};};
 app.setErrorHandler((e,_req,reply)=>reply.code(e instanceof AccessError?e.status:500).send({error:{code:e.code??'internal_error'}}));
 registerAccountRoutes(app,{run,verifyEmail:verify});
 const post=(path,payload,headers={})=>app.inject({method:'POST',url:'/internal/account/'+path,payload,headers});
 const get=(path,access)=>app.inject({method:'GET',url:'/internal/account/'+path,headers:access?{authorization:'Bearer '+access}:{}});
 const proof=accessToken=>({provider:'supabase',accessToken,device:{platform:'ios'}});
 const challenge=await post('apple/challenge',{nonceMode:'sha256'});assert.equal(challenge.statusCode,200,challenge.body);
 const issued=challenge.json();assert.equal((await db.query('SELECT nonce_digest FROM apple_login_challenges WHERE id=$1',[issued.challengeId])).rows[0].nonce_digest,sha256(sha256(issued.nonce)));
 assert.equal((await post('apple/challenge',{nonceMode:'invalid'})).statusCode,400);
 assert.equal((await get('profile')).statusCode,401);
 assert.equal((await post('sign-in',proof('bad'))).statusCode,401);
 assert.equal((await post('sign-in',{...proof('first'),ownerKey:'spoof'})).statusCode,400);
 const result=await post('sign-in',proof('first'));assert.equal(result.statusCode,200,result.body);assert.equal(result.headers['cache-control'],'no-store');const a=result.json();
 const b=(await post('sign-in',proof('second'))).json();assert.notEqual(a.libraryID,b.libraryID);
 assert.equal((await get('devices',a.accessToken)).json().length,1);
 assert.equal((await app.inject({method:'DELETE',url:'/internal/account/devices/'+a.deviceID,headers:{authorization:'Bearer '+b.accessToken}})).statusCode,404);
 const rotated=await post('refresh',{refreshToken:a.refreshToken});assert.equal(rotated.statusCode,200,rotated.body);
 assert.equal((await get('profile',a.accessToken)).statusCode,401);
 const access=rotated.json().accessToken;
 assert.equal((await get('profile',access)).statusCode,200);
 const purchase=await post('entitlements/verify',{signedTransaction:'fixture'},{authorization:'Bearer '+access});assert.equal(purchase.statusCode,503);
 assert.equal((await post('sign-out',{}, {authorization:'Bearer '+access})).statusCode,200);
 assert.equal((await post('refresh',{refreshToken:a.refreshToken})).statusCode,401);
 assert.equal((await get('profile',access)).statusCode,401);
 }finally{await app.close();await db.close();}
});

test('public account admission limits simultaneous provider calls and rejects bursts without retaining client identifiers',async()=>{
 const {createAccountAdmission}=await import('../dist/account-admission.js');
 let now=0;const gate=createAccountAdmission({maxPerMinute:3,maxConcurrent:2,now:()=>now});
 const a=gate.acquire(),b=gate.acquire();
 assert.throws(()=>gate.acquire(),{code:'account_rate_limited'});
 a();a();const c=gate.acquire();
 b();c();assert.throws(()=>gate.acquire(),{code:'account_rate_limited'});
 now=60000;const d=gate.acquire();d();
});

test('refresh and access tokens cannot outlive the ninety-day account session maximum',async()=>{
 const db=new PGlite();try{
  await db.exec(readFileSync(new URL('../database/schema.review.sql',import.meta.url),'utf8').replace(/ROLLBACK;\s*$/,'COMMIT;'));
  const identity={provider:'apple',issuer,subject:'expired-fixture',ownerKey:'apple:expired-fixture',email:null};
  const a=await db.transaction(tx=>accountLogin(tx,identity,{platform:'ios'}));
  await db.query("UPDATE account_sessions SET created_at=now()-interval '91 days' WHERE device_id=$1",[a.deviceID]);
  await assert.rejects(db.transaction(tx=>requireAccount(tx,'Bearer '+a.accessToken)),{code:'invalid_session'});
  await assert.rejects(db.transaction(tx=>renewSession(tx,a.refreshToken)),{code:'invalid_session'});
  const b=await db.transaction(tx=>accountLogin(tx,identity,{platform:'macos'}));
  await db.query("UPDATE account_sessions SET created_at=now()-interval '90 days'+interval '2 minutes' WHERE device_id=$1",[b.deviceID]);
  const result=await db.transaction(tx=>renewSession(tx,b.refreshToken));
  assert.ok(new Date(result.expiresAt).getTime()<=Date.now()+125000);
 }finally{await db.close();}
});
test('per-source admission protects other clients from one burst and resets bounded windows',async()=>{
 const {createAccountAdmission,accountClientKey}=await import('../dist/account-admission.js');
 let now=0;
 const gate=createAccountAdmission({maxPerMinute:10,maxPerClient:2,maxConcurrent:2,now:()=>now});
 const one=()=>gate.acquire('source-a');
 one()();one()();assert.throws(one,{code:'account_rate_limited'});
 gate.acquire('source-b')();
 now=60000;one()();
 const key=accountClientKey('192.0.2.1','198.51.100.1',true);
 assert.equal(key,accountClientKey('::ffff:192.0.2.1','198.51.100.1',true));
 assert.notEqual(key,accountClientKey('192.0.2.2','198.51.100.1',true));
 assert.equal(accountClientKey('2001:db8:abcd:1234::1','198.51.100.1',true),accountClientKey('2001:db8:abcd:1234::99','198.51.100.1',true));
 assert.equal(accountClientKey('192.0.2.1','198.51.100.1',false),accountClientKey('192.0.2.2','198.51.100.1',false));
 assert.equal(accountClientKey('192.0.2.1,192.0.2.2','198.51.100.1',true),accountClientKey(undefined,'198.51.100.1',true));
 assert.ok(!key.includes('192.0.2.1'));
});
