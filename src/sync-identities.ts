import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {AccessError} from './auth/authorization.js';
const storage=new AsyncLocalStorage<{ids:string[];offset:number}>();
export function newResourceID():string{
 const plan=storage.getStore();if(!plan)return randomUUID();
 const id=plan.ids[plan.offset++];if(!id)throw new AccessError(422,'native_identity_plan_exhausted');return id;
}
export async function withNativeIdentities<T>(ids:string[]|undefined,work:()=>Promise<T>):Promise<T>{
 if(ids===undefined)return work();
 if(ids.length>10000||new Set(ids.map(i=>i.toLowerCase())).size!==ids.length||ids.some(i=>!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(i)))throw new AccessError(422,'invalid_native_identity_plan');
 const plan={ids:[...ids],offset:0};
 return storage.run(plan,async()=>{const result=await work();if(plan.offset!==ids.length)throw new AccessError(422,'native_identity_plan_unused');return result;});
}
