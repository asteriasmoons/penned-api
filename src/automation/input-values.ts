import {record,type Definition,type Values,type JSONValue} from './types.js';

type Input={path:string[];control:string;resource?:string;stores?:string;storage?:string};
type Experience={fields:Input[];pathParameters?:string[]};
const paragraph=(text:string):JSONValue=>({type:'paragraph',...(text?{content:[{type:'text',text}]}:{})});

// Presentation adapters only. Existing structured values, explicit wire fields,
// resource boundaries and API validation remain authoritative.
export function actionInputValues(action:Definition,parameters:Values):Values {
 const experience=(action as Definition&{experience?:Experience}).experience;
 if(!experience)return parameters;
 const result=structuredClone(parameters);
 for(const field of experience.fields){
  const container=action.apiBinding?.parameters;
  const root=container&&record(result[container])&&!experience.pathParameters?.includes(field.path[0])?[container,...field.path]:field.path;
  let parent:Values=result;
  for(const key of root.slice(0,-1)){if(!record(parent[key])){parent=undefined as any;break;}parent=parent[key] as Values;}
  if(!parent)continue;
  const key=root.at(-1)!,value=parent[key];
  if(value===undefined||value===null)continue;
  if(field.control==='resource'&&field.stores!=='blockReference'&&record(value)){
   const path=field.stores==='relativePath'?(record(value.file)?value.file.relativePath:value.relativePath):value.id;
   if(typeof path==='string')parent[key]=path;
  }
  if(['documentBody','contentDocument'].includes(field.control)&&typeof value==='string')parent[key]={type:'doc',content:value.split('\n').map(paragraph)};
  if(['documentBody','contentDocument'].includes(field.control)&&record(value)&&record(value.tipTapJSON))parent[key]=value.tipTapJSON as JSONValue;
  if(field.control==='block'&&typeof value==='string')parent[key]=paragraph(value);
  if(field.control==='block'&&record(value)&&record(value.node))parent[key]=value.node as JSONValue;
  if(field.control==='date'&&field.storage?.startsWith('unixSeconds')&&typeof value==='string'&&Number.isFinite(Date.parse(value))){const seconds=Date.parse(value)/1000;parent[key]=field.storage==='unixSecondsText'?String(seconds):seconds;}
 }
 return result;
}
