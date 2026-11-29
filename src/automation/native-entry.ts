import {ActionEngine} from './runtime.js';
import {randomUUID} from 'node:crypto';
import {validateShortcut} from './runtime.js';
import {importPackage, exportPackage} from './repository.js';
import {ActionError, type Host, type Registry, type Shortcut, type Context, type Values, type Invocation, type Definition} from './types.js';

const pending = new Map<string,{resolve:(value:any)=>void;reject:(reason:any)=>void}>();
const engines = new Map<string,ActionEngine>();
const plainInvocation=(i:Invocation)=>({executionID:i.executionID,shortcutID:i.shortcutID,stepID:i.stepID,invocationID:i.invocationID,idempotencyKey:i.idempotencyKey,context:i.context});
function invoke(kind:string,payload:any,signal?:AbortSignal):Promise<any>{
 const id=randomUUID();
 return new Promise((resolve,reject)=>{
  const abort=()=>{pending.delete(id);reject(new ActionError('cancelled'));(globalThis as any).webkit.messageHandlers.pennedAutomation.postMessage({id,kind:'cancelRequest',payload:{id}});};
  pending.set(id,{resolve:value=>{signal?.removeEventListener('abort',abort);resolve(value);},reject:error=>{signal?.removeEventListener('abort',abort);reject(error);}});
  if(signal?.aborted){abort();return;}signal?.addEventListener('abort',abort,{once:true});
  (globalThis as any).webkit.messageHandlers.pennedAutomation.postMessage({id,kind,payload});
 });
}
(globalThis as any).PennedAutomation={
 validate(registry:Registry,shortcut:Shortcut){validateShortcut(shortcut,registry);return true;},
 importPackage(raw:unknown,spaceID:string,registry:Registry){return importPackage(raw,spaceID,registry);},
 exportPackage(shortcut:Shortcut){return exportPackage(shortcut,id=>invoke('loadShortcut',{shortcutID:id,context:{spaceID:shortcut.spaceID}}));},
 respond(id:string,value:any,error?:string){const p=pending.get(id);if(!p)return;pending.delete(id);if(error)p.reject(new ActionError(error));else p.resolve(value);},
 cancel(id:string){engines.get(id)?.cancel(id);},
 async run(registry:Registry,shortcut:Shortcut,inputs:Values,context:Context,id:string){
  const call=(kind:string)=>(action:Definition,parameters:Values,i:Invocation)=>invoke(kind,{actionID:action.id,parameters,invocation:plainInvocation(i)},i.signal);
  const host:Host={supports:d=>d.availability!=='unavailable',
   authorize:async(d,i)=>{await invoke('authorize',{actionID:d.id,invocation:plainInvocation(i)},i.signal);},
   confirm:(d,i)=>invoke('confirm',{actionID:d.id,invocation:plainInvocation(i)},i.signal),
   api:call('api'),native:call('native'),network:call('network'),
   loadShortcut:(shortcutID,ctx,signal)=>invoke('loadShortcut',{shortcutID,context:ctx},signal),
   loadButton:(documentID,blockID,ctx,signal)=>invoke('loadButton',{documentID,blockID,context:ctx},signal),
   property:(reference,i)=>invoke('property',{reference,invocation:plainInvocation(i)},i.signal),
   progress:event=>{(globalThis as any).webkit.messageHandlers.pennedAutomation.postMessage({id:randomUUID(),kind:'progress',payload:event});},
  };
  const engine=new ActionEngine(registry,host);engines.set(id,engine);
  try{return await engine.run(shortcut,inputs,context,{executionID:id});}finally{engines.delete(id);}
 }
};
