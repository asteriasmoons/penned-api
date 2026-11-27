import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { transaction } from './database.js';
import { AccessError } from './auth/authorization.js';
import { createAppleChallenge, verifyApple, verifyEmail } from './account-identity.js';
import { accountLogin, requireAccount, renewSession, profile, updateProfile, listDevices, revokeDevice, deactivateAccount } from './account-service.js';
import { recordPurchase } from './account-entitlements.js';
import {createAccountAdmission,accountClientKey} from './account-admission.js';
const token=z.string().min(1).max(20000);
const device=z.object({name:z.string().max(200).optional(),platform:z.enum(['ios','ipados','macos'])}).strict();
const proof=z.discriminatedUnion('provider',[
 z.object({provider:z.literal('apple'),identityToken:token,challengeId:z.string().uuid(),device}).strict(),
 z.object({provider:z.literal('supabase'),accessToken:token,device}).strict()
]);
function parse<T>(schema:z.ZodType<T>,body:unknown):T {
 const result=schema.safeParse(body); if(!result.success) throw new AccessError(400,'invalid_request'); return result.data;
}
export function registerAccountRoutes(app:FastifyInstance,options:{run?:typeof transaction;verifyApple?:typeof verifyApple;verifyEmail?:typeof verifyEmail}={}) {
 const run=options.run??transaction,apple=options.verifyApple??verifyApple,email=options.verifyEmail??verifyEmail;
 const admission=createAccountAdmission();
 const admitted=async<T>(req:FastifyRequest,work:()=>Promise<T>):Promise<T>=>{const release=admission.acquire(accountClientKey(req.headers['x-real-ip'],req.ip,process.env.ACCOUNT_TRUST_RAILWAY_EDGE==='true'));try{return await work();}finally{release();}};
 // Native account namespace, separate from public Space integration API.
 app.addHook('onSend',async(req,reply,payload)=>{
  if(req.url.startsWith('/internal/account/')) {reply.header('Cache-Control','no-store');if(reply.statusCode===429)reply.header('Retry-After','60');}
  return payload;
 });
 app.post('/internal/account/apple/challenge',async req=>{const input=parse(z.object({nonceMode:z.enum(['raw','sha256']).default('raw')}).strict(),req.body??{});return admitted(req,()=>run(db=>createAppleChallenge(db,input.nonceMode)));});
 for(const recover of [false,true]) {
  app.post(recover?'/internal/account/recover':'/internal/account/sign-in',async req=>{
   const input=parse(proof,req.body);
   return admitted(req,()=>run(async db=>{
    const identity=input.provider==='apple'?await apple(db,input.identityToken,input.challengeId):await email(input.accessToken);
    return accountLogin(db,identity,input.device,recover);
   }));
  });
 }
 app.post('/internal/account/refresh',async req=>{
  const input=parse(z.object({refreshToken:token}).strict(),req.body);
  return admitted(req,()=>run(db=>renewSession(db,input.refreshToken)));
 });
 app.get('/internal/account/profile',async req=>run(async db=>profile(db,await requireAccount(db,req.headers.authorization))));
 app.patch('/internal/account/profile',async req=>{
  const input=parse(z.object({displayName:z.string().max(200).nullable().optional(),preferences:z.record(z.string(),z.unknown()).optional(),avatarObjectKey:z.string().max(1024).nullable().optional()}).strict(),req.body);
  return run(async db=>updateProfile(db,await requireAccount(db,req.headers.authorization),input));
 });
 app.get('/internal/account/devices',async req=>run(async db=>listDevices(db,await requireAccount(db,req.headers.authorization))));
 app.delete('/internal/account/devices/:deviceId',async req=>{
  const {deviceId}=parse(z.object({deviceId:z.string().uuid()}),req.params);
  return run(async db=>{await revokeDevice(db,await requireAccount(db,req.headers.authorization),deviceId);return {revoked:true};});
 });
 app.post('/internal/account/sign-out',async req=>run(async db=>{
  const scope=await requireAccount(db,req.headers.authorization); await revokeDevice(db,scope,scope.deviceID); return {revoked:true};
 }));
 app.post('/internal/account/deactivate',async req=>run(async db=>deactivateAccount(db,await requireAccount(db,req.headers.authorization))));
 app.post('/internal/account/entitlements/verify',async req=>{
  const {signedTransaction}=parse(z.object({signedTransaction:token}).strict(),req.body);
  return run(async db=>recordPurchase(db,await requireAccount(db,req.headers.authorization),signedTransaction));
 });
}
