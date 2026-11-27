import type {DocOperation,Schema} from './documentation-policy.js';
// Samples are illustrative and checked against the real handler validator by the
// export script. They are not asserted to refer to real resources or live credentials.
export function sampleSchema(s:Schema,root:Schema=s,key='',depth=0):any{
 if(depth>16)return undefined;
 if(s.$ref){const parts=String(s.$ref).split('/').slice(1);let target:any=root;for(const p of parts)target=target?.[p.replace(/~1/g,'/').replace(/~0/g,'~')];return target?sampleSchema(target,root,key,depth+1):undefined;}
 if(Object.hasOwn(s,'const'))return s.const;
 if(s.default!==undefined)return s.default;
 if(s.enum?.length)return s.enum[0];
 const variants=s.anyOf??s.oneOf;
 if(variants){const preferred=variants.find((x:Schema)=>x.properties?.mode?.const==='signed')??variants.find((x:Schema)=>x.type!=='null')??variants[0];return sampleSchema(preferred,root,key,depth+1);}
 if(s.type==='object'||s.properties){
  if(key==='node'||key==='tipTapJSON')return key==='node'?{type:'paragraph',content:[{type:'text',text:'Example'}]}:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Example'}]}]};
  const out:Record<string,unknown>={};
  for(const name of s.required??[]){const property=s.properties?.[name];if(property)out[name]=sampleSchema(property,root,name,depth+1);}
  return out;
 }
 if(s.type==='array')return Array.from({length:Math.max(1,s.minItems??0)},()=>sampleSchema(s.items??{},root,key,depth+1));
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
 if(s.type==='string')return 'Example'.padEnd(s.minLength??1,'x');
 return {};
}
export function examplePath(d:DocOperation){
 let path=d.path.replace(/\{([^}]+)\}/g,(_m,k)=>k==='date'?'2026-01-01':'REPLACE_WITH_'+String(k).toUpperCase());
 if(d.path==='/v1/search')path+='?q=example';
 if(d.path==='/v1/ids/resolve')path+='?id=REPLACE_WITH_ID';
 return path;
}
export function renderExamples(d:DocOperation):Record<string,string>{
 const path=examplePath(d),mutation=!['GET','HEAD'].includes(d.method),body=d.exampleValidated&&mutation?JSON.stringify(d.requestExample):undefined;
 if(mutation&&body===undefined)return {};
 const idem=d.idempotencyKey==='required'||d.transport==='multipart',jsonBody=body!==undefined;
 const lines=[
  'curl -X '+d.method+' "$PENNED_API_BASE'+path+'"',
  '  -H "Authorization: Bearer $PENNED_API_KEY"',
  ...(idem?['  -H "Idempotency-Key: $PENNED_IDEMPOTENCY_KEY"']:[]),
  ...(jsonBody?['  -H "Content-Type: application/json"','  --data '+ "'"+body.replace(/'/g,"'\\''")+"'"]:[])
 ];
 const headerLines=['"Authorization": "Bearer " + key',...(idem?['"Idempotency-Key": idempotencyKey']:[]),...(jsonBody?['"Content-Type": "application/json"']:[])];
 const js='const base = process.env.PENNED_API_BASE;\nconst key = process.env.PENNED_API_KEY;\nconst idempotencyKey = process.env.PENNED_IDEMPOTENCY_KEY;\nconst response = await fetch(base + '+JSON.stringify(path)+', {\n  method: '+JSON.stringify(d.method)+',\n  headers: { '+headerLines.join(', ')+' }'+(jsonBody?',\n  body: JSON.stringify('+body+')':'')+'\n});\nif (!response.ok) throw new Error(await response.text());\n'+(d.transport==='binary'?'const bytes = await response.arrayBuffer();':'const result = await response.json();');
 const ts=js.replace('const base = process.env.PENNED_API_BASE;','const base: string = process.env.PENNED_API_BASE!;').replace('const key = process.env.PENNED_API_KEY;','const key: string = process.env.PENNED_API_KEY!;').replace('const idempotencyKey = process.env.PENNED_IDEMPOTENCY_KEY;','const idempotencyKey: string = process.env.PENNED_IDEMPOTENCY_KEY!;');
 const py='import os, json, urllib.request\nbase = os.environ["PENNED_API_BASE"]\nheaders = {"Authorization": "Bearer " + os.environ["PENNED_API_KEY"]'+(idem?', "Idempotency-Key": os.environ["PENNED_IDEMPOTENCY_KEY"]':'')+(jsonBody?', "Content-Type": "application/json"':'')+'}\nrequest = urllib.request.Request(base + '+JSON.stringify(path)+', headers=headers, method='+JSON.stringify(d.method)+(jsonBody?', data='+JSON.stringify(body)+'.encode("utf-8")':'')+')\nwith urllib.request.urlopen(request) as response:\n    '+(d.transport==='binary'?'result = response.read()':'result = json.load(response)');
 const swift='import Foundation\n// baseURL and key are obtained from secure configuration.\nvar request = URLRequest(url: URL(string: baseURL.absoluteString + '+JSON.stringify(path)+')!)\nrequest.httpMethod = '+JSON.stringify(d.method)+'\nrequest.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")'+(idem?'\nrequest.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")':'')+(jsonBody?'\nrequest.setValue("application/json", forHTTPHeaderField: "Content-Type")\nrequest.httpBody = Data('+JSON.stringify(body)+'.utf8)':'')+'\nlet (data, response) = try await URLSession.shared.data(for: request)\nguard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw URLError(.badServerResponse) }';
 const shortcuts='1. URL: API Base URL + '+path+'\n2. Get Contents of URL — Method: '+d.method+'\n3. Headers: Authorization = Bearer [securely supplied key]'+(idem?'; Idempotency-Key = [stable request ID]':'')+(jsonBody?'; Content-Type = application/json\n4. Request Body: JSON\n'+JSON.stringify(d.requestExample,null,2):'')+'\n5. '+(d.transport==='binary'?'Handle the returned file bytes.':'Get Dictionary from Input and inspect data or error.');
 return {'cURL':lines.join(' \\\n'),'Swift':swift,'Python':py,'JavaScript':js,'TypeScript':ts,'Apple Shortcuts':shortcuts};
}
