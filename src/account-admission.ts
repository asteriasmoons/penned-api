import {AccessError} from './auth/authorization.js';
// Single-replica admission control: protects the shared database pool and
// upstream identity providers. No client IP, token or identifying data is retained.
export function createAccountAdmission({maxPerMinute=120,maxConcurrent=2,now=()=>performance.now()}={}){
 let windowStart=now(),used=0,active=0;
 return {acquire(){
  const current=now();
  if(current-windowStart>=60000){windowStart=current;used=0;}
  if(used>=maxPerMinute||active>=maxConcurrent)throw new AccessError(429,'account_rate_limited');
  used++;active++;let released=false;
  return ()=>{if(!released){released=true;active--;}};
 }};
}
