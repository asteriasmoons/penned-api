import type {DocOperation} from './documentation-policy.js';
import {renderExamples} from './documentation-examples.js';
const escape=(value:unknown)=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function playgroundPanel(op:DocOperation,base:string,apiOrigin:string){
 const mutation=!['GET','HEAD'].includes(op.method),multipart=op.transport==='multipart';
 const fields=(names:string[],kind:string)=>names.map(name=>{
  const schema=op.querySchemas?.[name];
  const required=kind==='path'||name==='q'||name==='id'&&op.path==='/v1/ids/resolve';
  const label=escape(name)+(required?' *':'');
  if(kind==='query'&&Array.isArray(schema?.enum))return '<label>'+label+'<select data-kind="'+kind+'" data-name="'+escape(name)+'"><option value="">Default / omit</option>'+schema.enum.map((v:unknown)=>'<option value="'+escape(v)+'">'+escape(v)+'</option>').join('')+'</select></label>';
  return '<label>'+label+'<input autocomplete="off" data-kind="'+kind+'" data-name="'+escape(name)+'" '+(required?'required ':'')+'placeholder="'+escape(name==='date'?'YYYY-MM-DD':kind==='path'?'Resource ID':'Optional')+'"></label>';
 }).join('');
 const examples=Object.entries(renderExamples(op));
 const example=op.exampleValidated?JSON.stringify(op.requestExample,null,2):'{}';
 return '<details class="playground" data-execute="'+escape(base+'/execute/'+op.operationId)+'" data-method="'+escape(op.method)+'" data-path="'+escape(op.path)+'" data-origin="'+escape(apiOrigin)+'" data-mutation="'+mutation+'"><summary>Try it out</summary>'+
 '<p class="live-note">Live API request — changes affect your actual Penned Space. Authenticated as the selected key.</p>'+
 '<div class="request-url"><strong>'+escape(op.method)+'</strong> <code data-url></code></div>'+
 (op.pathParameters?.length?'<h3>Path parameters</h3>'+fields(op.pathParameters,'path'):'')+
 (op.queryParameters?.length?'<h3>Query parameters</h3>'+fields(op.queryParameters,'query'):'')+
 '<h3>Request headers</h3><p>Authorization: selected key (secure browser session)</p>'+
 (mutation?'<label>Idempotency-Key'+(op.idempotencyKey==='required'?' *':'')+'<input data-idempotency autocomplete="off" placeholder="Unique request ID — reuse only for an identical retry"></label><button type="button" data-new-key>Generate new key</button><label>Prefer<select data-prefer><option value="">Default</option><option value="return=minimal">return=minimal</option>'+(op.asyncEligible?'<option value="respond-async">respond-async</option><option value="return=minimal, respond-async">return=minimal, respond-async</option>':'')+'</select></label>':'')+
 (multipart?'<label>Body format<select data-body-format><option value="json">JSON / signed upload / URL import</option><option value="multipart">Multipart file</option></select></label><div data-file-controls hidden><label>File<input type="file" data-file></label>'+(op.operationId==='post_v1_attachments'?'<label>Document ID<input data-file-document autocomplete="off"></label>':'')+(op.method==='PATCH'?'<label>Revision<input data-file-revision autocomplete="off"></label>':'')+'</div>':'')+
 (mutation?'<div data-json-controls><label>Request body (JSON)<textarea data-body rows="10" spellcheck="false" autocomplete="off">'+escape(example)+'</textarea></label><button type="button" data-format-json>Format JSON</button></div>':'')+
 (examples.length?'<h3>Code examples</h3><label>Language<select data-language>'+examples.map(([name],index)=>'<option value="'+index+'">'+escape(name)+'</option>').join('')+'</select></label>'+examples.map(([name,code],index)=>'<pre data-code-index="'+index+'"'+(index?' hidden':'')+'>'+escape(code)+'</pre>').join('')+'<button type="button" data-copy-code>Copy example</button>':'')+
 '<div class="playground-actions"><button type="button" data-send>Send request</button><button type="button" data-copy-curl>Copy cURL</button></div><p data-message role="status" aria-live="polite"></p>'+
 '<div data-result hidden><h3>Server response</h3><p data-status></p><details><summary>Response headers</summary><pre data-headers></pre></details><pre data-response tabindex="0"></pre><button type="button" data-copy-response>Copy response</button><button type="button" data-download hidden>Save response file</button></div></details>';
}
