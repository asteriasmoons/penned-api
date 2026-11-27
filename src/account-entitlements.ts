import { SignedDataVerifier, Environment } from '@apple/app-store-server-library';
import type { PoolClient } from 'pg';
import { AccessError } from './auth/authorization.js';
import type { AccountScope } from './account-service.js';

function config() {
 const certificates=process.env.APPLE_ROOT_CERTIFICATES_BASE64?.split(',').filter(Boolean).map(c=>Buffer.from(c,'base64'))??[];
 const bundle=process.env.APPLE_CLIENT_ID, mode=process.env.APP_STORE_ENVIRONMENT;
 const appID=Number(process.env.APP_STORE_APP_ID);
 if(!certificates.length||!bundle||!['Production','Sandbox'].includes(mode??'')||(mode==='Production'&&(!Number.isSafeInteger(appID)||appID<=0))) throw new AccessError(503,'purchase_configuration_required');
 const products=JSON.parse(process.env.APP_STORE_PRODUCT_ENTITLEMENTS??'{}') as Record<string,string>;
 if(!Object.keys(products).length) throw new AccessError(503,'purchase_configuration_required');
 return {mode:mode!,products,verifier:new SignedDataVerifier(certificates,true,mode==='Production'?Environment.PRODUCTION:Environment.SANDBOX,bundle,mode==='Production'?appID:undefined)};
}
export async function recordPurchase(db:PoolClient,scope:AccountScope,signedTransaction:string) {
 const {mode,products,verifier}=config();
 let data;
 try {data=await verifier.verifyAndDecodeTransaction(signedTransaction);}
 catch {throw new AccessError(401,'invalid_purchase');}
 const {productId,originalTransactionId,transactionId,signedDate,appAccountToken,expiresDate,revocationDate}=data;
 if(!productId||!Object.hasOwn(products,productId)||!originalTransactionId||!transactionId||typeof signedDate!=='number'||!Number.isFinite(signedDate)||!appAccountToken) throw new AccessError(422,'unsupported_purchase');
 const account=await db.query('SELECT purchase_token FROM accounts WHERE owner_key=$1',[scope.ownerKey]);
 if(String(account.rows[0]?.purchase_token).toLowerCase()!==appAccountToken.toLowerCase()) throw new AccessError(403,'purchase_owner_mismatch');
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[mode+':'+originalTransactionId]);
 const prior=await db.query('SELECT owner_key,signed_at FROM app_store_transactions WHERE environment=$1 AND original_transaction_id=$2',[mode,originalTransactionId]);
 if(prior.rowCount&&prior.rows[0].owner_key!==scope.ownerKey) throw new AccessError(409,'purchase_already_bound');
 await db.query(`INSERT INTO app_store_transactions(environment,original_transaction_id,owner_key,product_id,transaction_id,signed_at,expires_at,revoked_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(environment,original_transaction_id) DO UPDATE SET product_id=EXCLUDED.product_id,transaction_id=EXCLUDED.transaction_id,signed_at=EXCLUDED.signed_at,expires_at=EXCLUDED.expires_at,revoked_at=EXCLUDED.revoked_at WHERE app_store_transactions.signed_at<EXCLUDED.signed_at`,[mode,originalTransactionId,scope.ownerKey,productId,transactionId,new Date(signedDate),expiresDate==null?null:new Date(expiresDate),revocationDate==null?null:new Date(revocationDate)]);
 // Recompute rather than accept client-submitted tier. Sandbox must run in an isolated backend.
 await db.query("DELETE FROM account_entitlements WHERE owner_key=$1 AND provider='apple'",[scope.ownerKey]);
 const rows=await db.query('SELECT product_id,expires_at FROM app_store_transactions WHERE owner_key=$1 AND environment=$2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())',[scope.ownerKey,mode]);
 const grants=new Map<string,Date|null>();
 for(const row of rows.rows) {
  if(!Object.hasOwn(products,row.product_id)) continue;
  const name=products[row.product_id], expiry=row.expires_at as Date|null;
  if(!grants.has(name)||(grants.get(name)!==null&&(expiry===null||expiry>grants.get(name)!))) grants.set(name,expiry);
 }
 for(const [name,expiry] of grants) await db.query("INSERT INTO account_entitlements(owner_key,entitlement,provider,verified_at,expires_at) VALUES($1,$2,'apple',now(),$3) ON CONFLICT(owner_key,entitlement) DO UPDATE SET verified_at=now(),expires_at=EXCLUDED.expires_at,provider='apple'",[scope.ownerKey,name,expiry]);
 return {entitlements:Array.from(grants,([entitlement,expiresAt])=>({entitlement,expiresAt}))};
}
