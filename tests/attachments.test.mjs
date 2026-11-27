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

test('patched image library creates and inspects a real bounded PNG preview',async()=>{
 const {default:sharp}=await import('sharp');
 const {Readable}=await import('node:stream');
 const {stageStream}=await import('../dist/attachment-input.js');
 const {inspectMedia,makePreview}=await import('../dist/attachment-preview.js');
 const input=await sharp({create:{width:1200,height:600,channels:3,background:'#f09'}}).png().toBuffer();
 const staged=await stageStream(Readable.from([input]),'fixture.png','image/png');
 let preview;
 try{
  const media=await inspectMedia(staged);assert.equal(media.kind,'image');assert.equal(media.width,1200);
  preview=await makePreview(staged,media);assert.equal(preview.status,'ready');
  const meta=await sharp(preview.file.source).metadata();assert.equal(meta.width,1000);assert.equal(meta.height,500);
 }finally{await preview?.file?.dispose();await staged.dispose();}
});


test('migration body streaming never holds the account transaction and reauthenticates before staging',async()=>{
 process.env.DATABASE_URL='postgres://fixture:fixture@127.0.0.1:1/fixture';
 process.env.NATIVE_SYNC_ENABLED='true';process.env.NATIVE_MIGRATION_ENABLED='true';
 const {default:Fastify}=await import('fastify');
 const {registerMigrationRoutes}=await import('../dist/migration-routes.js');
 const {Readable}=await import('node:stream');
 const {createHash}=await import('node:crypto');
 const app=Fastify({logger:false});let active=0,auth=0,observed=-1;
 const data=Buffer.from('fixture');const sha256=createHash('sha256').update(data).digest('hex');
 const manifest=Buffer.from(JSON.stringify({path:'fixture.txt',sha256,bytes:data.length})).toString('base64');
 const tx=async work=>{active++;try{return await work({query:async sql=>{
  if(sql.includes('FROM account_sessions')){auth++;return {rowCount:1,rows:[{ownerKey:'apple:fixture',libraryID:'fixture-library',deviceID:'fixture-device',sessionID:'fixture-session'}]};}
  if(sql.includes('FROM library_migrations'))return {rows:[{kind:'legacy',status:'committed'}]};
  return {rows:[]};
 }});}finally{active--;}};
 app.addHook('preHandler',async req=>{req.parts=async function*(){observed=active;yield {type:'file',fieldname:'file',filename:'fixture.txt',mimetype:'text/plain',file:Readable.from([data])};};});
 registerMigrationRoutes(app,{},tx);
 try{
  const r=await app.inject({method:'POST',url:'/internal/sync/migrations/fixture/assets?manifest='+encodeURIComponent(manifest),headers:{authorization:'Bearer pna_'+'x'.repeat(43)}});
  assert.equal(r.statusCode,200,r.body);assert.equal(observed,0,'multipart body must not hold account row locks');assert.equal(auth,2,'must revalidate session after reading body');assert.equal(active,0);
 }finally{await app.close();}
});

test('disconnected or stalled multipart upload rejects even if the parser never yields',async()=>{
 const {readMultipart}=await import('../dist/attachment-input.js');
 const {EventEmitter}=await import('node:events');
 for(const disconnected of [true,false]){
  const raw=new EventEmitter();raw.complete=false;raw.aborted=false;raw.destroy=()=>{raw.destroyed=true};
  const req={raw,parts:()=>({[Symbol.asyncIterator](){return this},next:()=>new Promise(()=>{}),return:async()=>({done:true})})};
  const work=readMultipart(req,35);
  const timer=setTimeout(()=>{if(disconnected){raw.aborted=true;raw.emit('aborted');}},5);
  let watchdog;try{await assert.rejects(Promise.race([work,new Promise((_,reject)=>{watchdog=setTimeout(()=>reject(Error('parser never settled')),250)})]),{code:disconnected?'upload_interrupted':'upload_timeout'});}
  finally{clearTimeout(timer);clearTimeout(watchdog)}
  assert.equal(raw.listenerCount('aborted'),0);assert.equal(raw.listenerCount('close'),0);
 }
});
