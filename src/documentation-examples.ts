import type {DocOperation,Schema} from './documentation-policy.js';
import type {RequestLesson} from './documentation-activities.js';
// Samples are illustrative and checked against the real handler validator by the
// export script. They are not asserted to refer to real resources or live credentials.
export function sampleSchema(s:Schema,root:Schema=s,key='',depth=0,includeOptional=false):any{
 if(depth>16)return undefined;
 if(s.$ref){const parts=String(s.$ref).split('/').slice(1);let target:any=root;for(const p of parts)target=target?.[p.replace(/~1/g,'/').replace(/~0/g,'~')];return target?sampleSchema(target,root,key,depth+1,includeOptional):undefined;}
 if(Object.hasOwn(s,'const'))return s.const;
 if(s.default!==undefined)return s.default;
 if(s.enum?.length)return s.enum[0];
 const variants=s.anyOf??s.oneOf;
 if(variants){const preferred=variants.find((x:Schema)=>x.properties?.mode?.const==='signed')??variants.find((x:Schema)=>x.type!=='null')??variants[0];return sampleSchema(preferred,root,key,depth+1,includeOptional);}
 if(s.type==='object'||s.properties){
  if(key==='node'||key==='tipTapJSON')return key==='node'?{type:'paragraph',content:[{type:'text',text:'Example'}]}:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Example'}]}]};
  const out:Record<string,unknown>={};
  for(const name of includeOptional?Object.keys(s.properties??{}):s.required??[]){const property=s.properties?.[name];if(property)out[name]=sampleSchema(property,root,name,depth+1,includeOptional);}
  return out;
 }
 if(s.type==='array')return Array.from({length:Math.max(1,s.minItems??0)},()=>sampleSchema(s.items??{},root,key,depth+1,includeOptional));
 if(s.type==='integer'||s.type==='number')return Math.max(s.minimum??0,key==='bytes'?1:0);
 if(s.type==='boolean')return false;
 if(s.type==='null')return null;
 if(key==='sha256')return 'a'.repeat(64);
 if(key==='secret')return 'A'.repeat(43);
 if(s.format==='uri'||s.format==='url'||['url','destination'].includes(key))return 'https://example.invalid/resource';
 if(s.format==='date-time')return '2026-01-01T00:00:00Z';
 if(key==='revision'||key==='appendRevision')return 'REPLACE_WITH_REVISION';
 if(/id$/i.test(key))return 'REPLACE_WITH_'+key.toUpperCase();
 if(key==='filename')return 'example.txt';
 if(key==='categories')return 'documents';
 if(key==='timeZoneID')return 'America/Chicago';
 if(s.type==='string')return (['title','name','viewName'].includes(key)?'Project notes':'Example').padEnd(s.minLength??1,'x');
 return {};
}
export function examplePath(d:DocOperation,lesson?:RequestLesson){
 let path=d.path.replace(/\{([^}]+)\}/g,(_m,k)=>lesson?encodeURIComponent(lesson.parameters?.[k]??(()=>{throw new Error('Author the example URL parameter '+d.operationId+':'+k);})()):'REPLACE_WITH_'+String(k).toUpperCase());
 if(lesson?.query&&Object.keys(lesson.query).length)path+='?'+new URLSearchParams(lesson.query);
 return path;
}
export function renderExamples(d:DocOperation,lesson?:RequestLesson):Record<string,string>{
 const path=examplePath(d,lesson),mutation=!['GET','HEAD'].includes(d.method),value=lesson?lesson.body:d.requestExample,body=mutation&&value!==undefined?JSON.stringify(value):undefined;
 const idem=d.group==='Shortcuts'&&(d.idempotencyKey==='required'||!!lesson?.headers?.['Idempotency-Key']),jsonBody=body!==undefined;
 const extraHeaders={...(mutation&&d.preferSupported!==false?{Prefer:'return=minimal'}:{}),...Object.fromEntries(Object.entries(lesson?.headers??{}).filter(([key])=>key.toLowerCase()!=='idempotency-key'))};
 const lines=[
  'curl -X '+d.method+' "$PENNED_API_BASE'+path+'"',
  '  -H "Authorization: Bearer $PENNED_API_KEY"',
  ...Object.entries(extraHeaders).map(([name,value])=>'  -H "'+name+': '+value+'"'),
  ...(idem?['  -H "Idempotency-Key: $PENNED_IDEMPOTENCY_KEY"']:[]),
  ...(jsonBody?['  -H "Content-Type: application/json"','  --data '+ "'"+body.replace(/'/g,"'\\''")+"'"]:[])
 ];
 const headerLines=['"Authorization": "Bearer " + key',...Object.entries(extraHeaders).map(([name,value])=>JSON.stringify(name)+': '+JSON.stringify(value)),...(idem?['"Idempotency-Key": idempotencyKey']:[]),...(jsonBody?['"Content-Type": "application/json"']:[])];
 const js='const base = process.env.PENNED_API_BASE;\nconst key = process.env.PENNED_API_KEY;\n'+(idem?'const idempotencyKey = process.env.PENNED_IDEMPOTENCY_KEY;\n':'')+'const response = await fetch(base + '+JSON.stringify(path)+', {\n  method: '+JSON.stringify(d.method)+',\n  headers: { '+headerLines.join(', ')+' }'+(jsonBody?',\n  body: JSON.stringify('+body+')':'')+'\n});\nif (!response.ok) throw new Error(await response.text());\n'+(d.transport==='binary'?'const bytes = await response.arrayBuffer();':'const result = await response.json();');
 const ts=js.replace('const base = process.env.PENNED_API_BASE;','const base: string = process.env.PENNED_API_BASE!;').replace('const key = process.env.PENNED_API_KEY;','const key: string = process.env.PENNED_API_KEY!;').replace('const idempotencyKey = process.env.PENNED_IDEMPOTENCY_KEY;','const idempotencyKey: string = process.env.PENNED_IDEMPOTENCY_KEY!;');
 const py='import os, json, urllib.request\nbase = os.environ["PENNED_API_BASE"]\nheaders = {"Authorization": "Bearer " + os.environ["PENNED_API_KEY"]'+(idem?', "Idempotency-Key": os.environ["PENNED_IDEMPOTENCY_KEY"]':'')+(jsonBody?', "Content-Type": "application/json"':'')+'}\nrequest = urllib.request.Request(base + '+JSON.stringify(path)+', headers=headers, method='+JSON.stringify(d.method)+(jsonBody?', data='+JSON.stringify(body)+'.encode("utf-8")':'')+')\nwith urllib.request.urlopen(request) as response:\n    '+(d.transport==='binary'?'result = response.read()':'result = json.load(response)');
 const swift='import Foundation\n// baseURL and key are obtained from secure configuration.\nvar request = URLRequest(url: URL(string: baseURL.absoluteString + '+JSON.stringify(path)+')!)\nrequest.httpMethod = '+JSON.stringify(d.method)+'\nrequest.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")'+(idem?'\nrequest.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")':'')+(jsonBody?'\nrequest.setValue("application/json", forHTTPHeaderField: "Content-Type")\nrequest.httpBody = Data('+JSON.stringify(body)+'.utf8)':'')+'\nlet (data, response) = try await URLSession.shared.data(for: request)\nguard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw URLError(.badServerResponse) }';
 const raw=d.method+' '+path+' HTTP/1.1\nHost: YOUR_API_HOST\nAuthorization: Bearer YOUR_API_KEY'+(idem?'\nIdempotency-Key: YOUR_REQUEST_ID':'')+(jsonBody?'\nContent-Type: application/json\n\n'+JSON.stringify(JSON.parse(body!),null,2):'')+'\n';
 const shell='#!/bin/sh\nset -eu\n: "${PENNED_API_BASE:?Set the complete connection base URL}"\n: "${PENNED_API_KEY:?Supply the API key securely}"\n'+(idem?': "${PENNED_IDEMPOTENCY_KEY:?Supply a stable request ID for this intention}"\n':'')+lines.join(' \\\n')+'\n';
 const examples:Record<string,string>={'cURL':lines.join(' \\\n'),'Raw HTTP':raw,'Swift':swift,'JavaScript':js,'TypeScript':ts,'Python':py,'Shell':shell};
 if(d.connectionScoped===false)for(const key of Object.keys(examples))examples[key]=examples[key].replaceAll('PENNED_API_BASE','PENNED_API_ORIGIN');
 else examples['Raw HTTP']=examples['Raw HTTP'].replace(d.method+' '+path,d.method+' /connections/CONNECTION_ID'+path);
 if(d.revisionHeader){
  for(const key of ['cURL','Shell'])examples[key]=examples[key].replace('  -H "Authorization: Bearer $PENNED_API_KEY"','  -H "Authorization: Bearer $PENNED_API_KEY" \\\n  -H "If-Match: $PENNED_REVISION"');
  examples['Raw HTTP']=examples['Raw HTTP'].replace('Authorization: Bearer YOUR_API_KEY','Authorization: Bearer YOUR_API_KEY\nIf-Match: CURRENT_SHORTCUT_REVISION');
  for(const key of ['JavaScript','TypeScript'])examples[key]=examples[key].replace('"Authorization": "Bearer " + key','"Authorization": "Bearer " + key, "If-Match": process.env.PENNED_REVISION'+(key==='TypeScript'?'!':''));
  examples.Python=examples.Python.replace('headers = {','headers = {"If-Match": os.environ["PENNED_REVISION"], ');
  examples.Swift=examples.Swift.replace('let (data, response)','// revision is the current saved shortcut revision.\nrequest.setValue(revision, forHTTPHeaderField: "If-Match")\nlet (data, response)');
 }
 if(lesson&&Object.keys(extraHeaders).length){
  const headers=Object.entries(extraHeaders);
  examples.Python=examples.Python.replace('headers = {','headers = {'+headers.map(([k,v])=>JSON.stringify(k)+': '+JSON.stringify(v)).join(', ')+', ');
  examples.Swift=examples.Swift.replace('let (data, response)',headers.map(([k,v])=>'request.setValue('+JSON.stringify(v)+', forHTTPHeaderField: '+JSON.stringify(k)+')').join('\n')+'\nlet (data, response)');
  examples['Raw HTTP']=examples['Raw HTTP'].replace('Authorization: Bearer YOUR_API_KEY','Authorization: Bearer YOUR_API_KEY\n'+headers.map(([k,v])=>k+': '+v).join('\n'));
 }
 if(d.transport==='binary'){
  const filename=d.path.endsWith('/thumbnail')?'attachment-preview':'meeting-notes.pdf';
  examples.cURL+=' \\\n  --output '+JSON.stringify(filename);
  examples.Shell=examples.Shell.trimEnd()+' \\\n  --output '+JSON.stringify(filename)+'\n';
 }
 return examples;
}
