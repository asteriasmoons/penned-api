import {createHmac,randomBytes} from 'node:crypto';
import ipaddr from 'ipaddr.js';
import {AccessError} from './auth/authorization.js';
const salt=randomBytes(32);
function network(value:unknown){
 if(typeof value!=='string'||value.length>64||value.includes('%'))return undefined;
 try{
  const ip=ipaddr.process(value);
  if(ip.kind()==='ipv4')return ip.toString();
  return ip.toByteArray().slice(0,8).join(':')+'/64';
 }catch{return undefined;}
}
// Railway overwrites X-Real-IP at its HTTP edge. Only enable this trust
// when there is no direct TCP ingress and all private peers are trusted.
export function accountClientKey(edge:unknown,peer:unknown,trustRailwayEdge=false){
 const address=(trustRailwayEdge?network(edge):undefined)??network(peer)??'unknown';
 return createHmac('sha256',salt).update(address).digest('hex');
}
// Single-replica protection; fixed windows, bounded storage and global
// concurrent request admission. No raw IPs or provider tokens retained.
export function createAccountAdmission({maxPerMinute=120,maxPerClient=20,maxConcurrent=2,now=()=>performance.now()}={}){
 let windowStart=now(),used=0,active=0;
 const clients=new Map<string,number>();
 return {acquire(client='unknown'){
  const current=now();
  if(current-windowStart>=60000){windowStart=current;used=0;clients.clear();}
  const count=clients.get(client)??0;
  if(used>=maxPerMinute||count>=maxPerClient||active>=maxConcurrent)throw new AccessError(429,'account_rate_limited');
  clients.set(client,count+1);used++;active++;let released=false;
  return ()=>{if(!released){released=true;active--;}};
 }};
}
