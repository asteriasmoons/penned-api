import test from 'node:test';
import assert from 'node:assert/strict';
import {validateContent,analyzeContent} from '../dist/resource-content.js';
import {independentContent} from '../dist/resource-clone.js';
test('native Mermaid diagram sync validation and clone preserve source and appearance',()=>{
 const attrs={id:'mermaid-original',source:'flowchart TD\n A[Start] --> B[Done]',theme:'forest',displayMode:'split',backgroundColor:'#123456',borderColor:'transparent',borderWidth:0,cornerRadius:8,padding:18,width:80,height:0,alignment:'center',textAlign:null,indent:0};
 const doc={type:'doc',content:[{type:'mermaidDiagram',attrs}]};
 assert.deepEqual(validateContent(doc,false),doc);
 assert.equal(analyzeContent(doc).plainText,attrs.source);
 const clone=independentContent(doc,new Map(),new Map(),new Map(),new Map(),new Map());
 assert.notEqual(clone.content[0].attrs.id,attrs.id);
 assert.deepEqual({...clone.content[0].attrs,id:attrs.id},attrs);
 assert.deepEqual(validateContent(clone,false),clone);
});
