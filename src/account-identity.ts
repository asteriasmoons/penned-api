import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { PoolClient } from 'pg';
import { AccessError } from './auth/authorization.js';

export const sha256=(value:string)=>createHash('sha256').update(value).digest('hex');
export type VerifiedIdentity={provider:'apple'|'supabase';issuer:string;subject:string;ownerKey:string;email:string|null};
const appleKeys=createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));
function required(name:string):string {
 const value=process.env[name]; if(!value) throw new AccessError(503,'identity_configuration_required'); return value;
}
export async function createAppleChallenge(db:PoolClient) {
 const id=randomUUID(), nonce=randomBytes(32).toString('hex');
 await db.query("INSERT INTO apple_login_challenges(id,nonce_digest,expires_at) VALUES($1,$2,now()+interval '5 minutes')",[id,sha256(nonce)]);
 return {challengeId:id,nonce}; // Set this exact nonce on ASAuthorizationAppleIDRequest.
}
export async function verifyApple(db:PoolClient, token:string, challengeId:string):Promise<VerifiedIdentity> {
 const audience=required('APPLE_CLIENT_ID');
 const issuer='https://appleid.apple.com';
 let payload;
 try { ({payload}=await jwtVerify(token,appleKeys,{issuer,audience,algorithms:['RS256'],requiredClaims:['sub','exp','iat','nonce'],maxTokenAge:'5 minutes'})); }
 catch { throw new AccessError(401,'invalid_apple_identity'); }
 if(typeof payload.sub!=='string'||!payload.sub||typeof payload.nonce!=='string') throw new AccessError(401,'invalid_apple_identity');
 const challenge=await db.query('UPDATE apple_login_challenges SET consumed_at=now() WHERE id=$1 AND nonce_digest=$2 AND expires_at>now() AND consumed_at IS NULL RETURNING id',[challengeId,sha256(payload.nonce)]);
 if(!challenge.rowCount) throw new AccessError(401,'invalid_apple_challenge');
 return {provider:'apple',issuer,subject:payload.sub,ownerKey:'apple:'+payload.sub,email:typeof payload.email==='string'&&(payload.email_verified===true||payload.email_verified==='true')?payload.email:null};
}
export async function verifyEmail(token:string):Promise<VerifiedIdentity> {
 const base=new URL(required('SUPABASE_URL'));
 if(base.protocol!=='https:') throw new AccessError(503,'identity_configuration_required');
 if(base.username||base.password||base.search||base.hash||base.pathname!=='/') throw new AccessError(503,'identity_configuration_required');
 const project=base.origin; // Native SupabaseConfiguration.projectID normalizes to the origin.
 const url=new URL('/auth/v1/user',base);
 const response=await fetch(url,{headers:{apikey:required('SUPABASE_PUBLISHABLE_KEY'),Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!response.ok) throw new AccessError(response.status>=500?503:401,'invalid_email_identity');
 const user=await response.json() as {id?:string;email?:string;email_confirmed_at?:string;is_anonymous?:boolean;app_metadata?:{provider?:string;providers?:string[]}};
 if(!user.id||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id))||user.is_anonymous||user.app_metadata?.provider!=='email'||!user.email_confirmed_at||!user.email) throw new AccessError(401,'invalid_email_identity');
 if(user.app_metadata.providers?.some(p=>p!=='email')) throw new AccessError(401,'linked_identity_not_supported');
 const subject=user.id.toLowerCase();
 return {provider:'supabase',issuer:new URL('/auth/v1',base).href,subject,ownerKey:'supabase:'+project+':'+subject,email:user.email};
}
