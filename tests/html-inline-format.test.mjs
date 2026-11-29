import test from 'node:test';
import assert from 'node:assert/strict';
import {validateContent} from '../dist/resource-content.js';
const attrs={highlight:'#FFE066',fontFamily:'Georgia, serif',fontSize:18,verticalAlign:null};
const doc=attrs=>({type:'doc',content:[{type:'paragraph',attrs:{id:'html-paragraph'},content:[{type:'text',text:'Formatted',marks:[{type:'inlineFormat',attrs}]}]}]});
test('HTML inline formatting survives native sync validation',()=>assert.deepEqual(validateContent(doc(attrs),false),doc(attrs)));
test('HTML format validation rejects unsafe CSS and invalid sizes',()=>{
 for(const invalid of [{fontFamily:'url(https://example.com)'},{highlight:'url(x)'},{fontSize:1000},{verticalAlign:'fixed'}])assert.throws(()=>validateContent(doc({...attrs,...invalid}),false));
});

test('combined imported formatting and native marks use editor schema order',()=>{
 const input=doc(attrs);
 input.content[0].content[0].marks.push({type:'bold'},{type:'textStyle',attrs:{color:'#800080',gradient:null}});
 assert.deepEqual(validateContent(input,false),input);
});
