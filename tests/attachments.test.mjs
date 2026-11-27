import test from 'node:test';
import assert from 'node:assert/strict';
import {safeFilename,validateFileSize,publicAddress,attachmentRevision,replaceAttachmentReferences} from '../dist/attachment-policy.js';

test('native-compatible filename cannot escape storage paths',()=>{
 assert.equal(safeFilename('../folder/photo.png'),'photo.png');
 assert.throws(()=>safeFilename('..'),{code:'invalid_filename'});
});
test('size must fit server cap and remaining allowance',()=>{
 assert.doesNotThrow(()=>validateFileSize(5,10,5n));
 assert.throws(()=>validateFileSize(6,10,5n),{code:'storage_allowance_exceeded'});
 assert.throws(()=>validateFileSize(11,10,100n),{code:'attachment_too_large'});
});
test('URL importer rejects local, private, metadata and IPv4-mapped private addresses',()=>{
 for(const value of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.0.1','::1','fc00::1','::ffff:127.0.0.1','100.64.0.1'])assert.equal(publicAddress(value),false,value);
 assert.equal(publicAddress('8.8.8.8'),true);
});
test('attachment revision changes when underlying bytes change even at same size',()=>{
 assert.notEqual(attachmentRevision({id:'a',attachmentRevision:'1'}),attachmentRevision({id:'a',attachmentRevision:'2'}));
});
test('replacement preserves block identities and updates every matching file payload',()=>{
 const root={type:'doc',content:[{type:'attachment',attrs:{id:'b1',file:{attachmentID:'a',relativePath:'old'}}},{type:'attachment',attrs:{id:'b2',file:{attachmentID:'a',relativePath:'old'}}}]};
 const next=replaceAttachmentReferences(root,{id:'a',relativePath:'old'}, {attachmentID:'a',relativePath:'new',name:'new.png'});
 assert.deepEqual(next.content.map(n=>n.attrs.id),['b1','b2']);
 assert.deepEqual(next.content.map(n=>n.attrs.file.relativePath),['new','new']);
 assert.equal(root.content[0].attrs.file.relativePath,'old');
});
