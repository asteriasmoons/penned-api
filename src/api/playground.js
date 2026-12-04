'use strict';
for (const panel of document.querySelectorAll('.playground')) {
 const find = selector => panel.querySelector(selector);
 const all = selector => [...panel.querySelectorAll(selector)];
 const method = panel.dataset.method;
 const mutation = panel.dataset.mutation === 'true';
 const body = find('[data-body]');
 const key = find('[data-idempotency]');
 const prefer = find('[data-prefer]');
 const format = find('[data-body-format]');
 const send = find('[data-send]');
 const message = find('[data-message]');
 const result = find('[data-result]');
 const responseOutput = find('[data-response]');
 const copyResponse = find('[data-copy-response]');
 const download = find('[data-download]');
 let responseText = '', responseBlob = null, responseName = 'penned-response';
 const notify = text => { message.textContent = text; };
 function collect() {
  const parameters = Object.fromEntries(all('[data-kind="path"]').map(input=>[input.dataset.name,input.value]));
  const query = Object.fromEntries(all('[data-kind="query"]').filter(input=>input.value!=='').map(input=>[input.dataset.name,input.value]));
  return {parameters,query};
 }
 function requestURL() {
  const {parameters,query} = collect();
  const path = panel.dataset.path.replace(/\{([^}]+)\}/g,(_,name)=>parameters[name]?encodeURIComponent(parameters[name]):'{'+name+'}');
  const q = new URLSearchParams(query).toString();
  return panel.dataset.origin+path+(q?'?'+q:'');
 }
 function refreshURL(){find('[data-url]').textContent=requestURL();}
 all('input,select').forEach(control=>control.addEventListener('input',refreshURL));
 refreshURL();
 if(key)key.value=crypto.randomUUID();
 let lastIntent='';
 find('[data-format-json]')?.addEventListener('click',()=>{try{body.value=JSON.stringify(JSON.parse(body.value),null,2);notify('JSON formatted.');}catch{notify('Invalid JSON.');}});
 format?.addEventListener('change',()=>{
  find('[data-file-controls]').hidden=format.value!=='multipart';
  find('[data-json-controls]').hidden=format.value==='multipart';
 });
 const language=find('[data-language]');
 language?.addEventListener('change',()=>{all('[data-code-index]').forEach(code=>{code.hidden=code.dataset.codeIndex!==language.value;});});
 find('[data-copy-code]')?.addEventListener('click',async()=>{try{const code=all('[data-code-index]').find(item=>item.dataset.codeIndex===language.value);await navigator.clipboard.writeText(code.textContent);notify('Code example copied. Replace placeholders and supply your own key.');}catch{notify('Clipboard unavailable.');}});
 const shellQuote = s=>"'"+String(s).replace(/'/g,"'\\''")+"'";
 find('[data-copy-curl]').addEventListener('click',async()=>{
  try {
   const parts=['curl -X '+method+' '+shellQuote(requestURL()),'-H "Authorization: Bearer $PENNED_API_KEY"'];
   if(key?.value)parts.push('-H '+shellQuote('Idempotency-Key: '+key.value));
   if(prefer?.value)parts.push('-H '+shellQuote('Prefer: '+prefer.value));
   if(mutation&&format?.value==='multipart'){
    parts.push('-F '+shellQuote('file=@'+(find('[data-file]').files[0]?.name??'FILE_PATH')));
    if(find('[data-file-document]')?.value)parts.push('-F '+shellQuote('documentID='+find('[data-file-document]').value));
    if(find('[data-file-revision]')?.value)parts.push('-F '+shellQuote('revision='+find('[data-file-revision]').value));
   }else if(mutation){parts.push('-H '+shellQuote('Content-Type: application/json'),'--data '+shellQuote(JSON.stringify(JSON.parse(body.value))));}
   await navigator.clipboard.writeText(parts.join(' \\\n  '));notify('cURL copied. Supply your API key in your own environment.');
  }catch{notify('Could not copy. Check JSON or browser clipboard permission.');}
 });
 function highlight(text){
  responseOutput.replaceChildren();
  const pattern=/"(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;
  let last=0;
  for(const match of text.matchAll(pattern)){
   responseOutput.append(document.createTextNode(text.slice(last,match.index)));
   const token=document.createElement('span');
   token.className=match[0].endsWith(':')?'json-key':match[0][0]==='"'?'json-string':/^(true|false|null)$/.test(match[0])?'json-literal':'json-number';
   token.textContent=match[0];responseOutput.append(token);last=match.index+match[0].length;
  }
  responseOutput.append(document.createTextNode(text.slice(last)));
 }
 send.addEventListener('click',async()=>{
  if(send.disabled)return;
  notify('');result.hidden=true;responseText='';responseBlob=null;download.hidden=true;copyResponse.disabled=false;
  const target=collect();
  if(Object.values(target.parameters).some(v=>!v.trim())||all('[data-kind="query"][required]').some(v=>!v.value.trim())){notify('Fill in all required parameters.');return;}
  let payload;
  const headers={'X-Penned-Playground':'1','X-Penned-Playground-Target':encodeURIComponent(JSON.stringify(target))};
  if(headers['X-Penned-Playground-Target'].length>8192){notify('Parameters exceed the playground request-header limit.');return;}
  if(mutation){
   if(prefer.value)headers.Prefer=prefer.value;
   if(format?.value==='multipart'){
    const file=find('[data-file]').files[0];
    if(!file){notify('Select a file to upload.');return;}
    payload=new FormData();
    if(find('[data-file-document]')?.value)payload.append('documentID',find('[data-file-document]').value);
    if(find('[data-file-revision]')?.value)payload.append('revision',find('[data-file-revision]').value);
    payload.append('file',file);
   }else{
    try{payload=JSON.stringify(JSON.parse(body.value));}catch{notify('Request body contains invalid JSON.');return;}
    headers['Content-Type']='application/json';
   }
  }
  if(method==='DELETE'&&!window.confirm('Send this live deletion request to Penned?'))return;
  const intent=JSON.stringify({target,prefer:prefer?.value,body:typeof payload==='string'?payload:[find('[data-file]')?.files[0]?.name,find('[data-file]')?.files[0]?.size]});
  if(key){if(intent!==lastIntent)key.value=crypto.randomUUID();headers['Idempotency-Key']=key.value;lastIntent=intent;}
  send.disabled=true;notify('Sending live request…');
  const started=performance.now();
  try{
   const r=await fetch(panel.dataset.execute,{method:'POST',credentials:'same-origin',redirect:'error',headers,body:payload});
   const type=r.headers.get('content-type')??'';
   const binary=r.headers.get('x-penned-playground-binary')==='1';
   if(binary){
    // Never render executable attachment content inline.
    responseBlob=await r.blob();
    responseName='penned-attachment';
    const filename=/filename\*=UTF-8''([^;]+)/i.exec(r.headers.get('content-disposition')??'');
    if(filename){try{responseName=decodeURIComponent(filename[1]);}catch{}}
    responseOutput.textContent='Binary attachment received: '+responseBlob.size+' bytes.';
    copyResponse.disabled=true;download.hidden=false;
   }else{
    responseText=await r.text();
    const previewLimit=1000000;
    if(responseText.length>previewLimit){
     responseOutput.textContent=responseText.slice(0,previewLimit)+'\n… Preview truncated. Copy or save the full response.';
     responseBlob=new Blob([responseText],{type:'application/octet-stream'});responseName='penned-response.json';download.hidden=false;
    }else if(type.includes('json')){
     try{responseText=JSON.stringify(JSON.parse(responseText),null,2);highlight(responseText);}catch{responseOutput.textContent=responseText;}
    }else responseOutput.textContent=responseText;
   }
   find('[data-status]').textContent=r.status+' '+(r.statusText||'')+' • '+Math.round(performance.now()-started)+' ms';
   find('[data-headers]').textContent=[...r.headers.entries()].filter(([k])=>k.toLowerCase()!=='set-cookie').map(([k,v])=>k+': '+v).join('\n');
   result.hidden=false;if(r.ok)lastIntent='';notify(r.ok?'Request completed.':'Request returned an error. Inspect the response.');
  }catch{notify('Connection interrupted. Retry the unchanged request here to check the same attempt, or inspect its result before starting another creation.');}
  finally{send.disabled=false;}
 });
 copyResponse.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(responseText);notify('Response copied.');}catch{notify('Clipboard unavailable.');}});
 download.addEventListener('click',()=>{
  if(!responseBlob)return;
  const url=URL.createObjectURL(new Blob([responseBlob],{type:'application/octet-stream'}));
  const link=document.createElement('a');link.href=url;link.download=responseName;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
}
