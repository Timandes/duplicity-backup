import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';
import * as direct from './backup-direct-source.mjs';
const linux=process.platform==='linux';
test('opens original source without a content copy and rejects replaced descendants',{skip:!linux},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-direct-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(join(root,'original'));await fs.mkdir(join(root,'original','sub'));await fs.writeFile(join(root,'original','sub','file'),'original');
 let allowed=true,reads=[];const ctx={deadlineAt:Date.now()+30000,signal:new AbortController().signal};
 const source=await direct.openDirectSource(root,'original',async p=>{reads.push(p);if(!allowed)throw Object.assign(Error(),{code:'authorization_required'});},ctx);t.after(()=>source.close());
 assert.equal(source.path,join(root,'original'));assert.deepEqual(await fs.readdir(root),['original']);
 const entries=[];for await(const e of source.entries('')){entries.push(e.path);if(e.type==='file'){let body='';for await(const b of e.open())body+=b;assert.equal(body,'original');}}
 assert.deepEqual(entries,['sub','sub/file']);assert.ok(reads.includes(join(root,'original','sub','file')));
 await fs.rename(join(root,'original','sub'),join(root,'outside'));await fs.symlink(join(root,'outside'),join(root,'original','sub'));
 await assert.rejects(async()=>{for await(const e of source.entries('')){if(e.type==='file')for await(const b of e.open())void b;}},{code:'unsafe_path'});
 allowed=false;await assert.rejects(source.verify(),{code:'authorization_required'});
});
test('non-Linux direct native paths fail closed',{skip:linux},async()=>{
 await assert.rejects(direct.openDirectSource('/tmp','',async()=>{},{}),{code:'platform_unsupported'});
});

test('an already-open file cannot continue after its parent is moved outside the source',{skip:!linux},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-direct-live-move-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(join(root,'source/sub'),{recursive:true});await fs.writeFile(join(root,'source/sub/file'),Buffer.alloc(200000,65));
 const source=await direct.openDirectSource(root,'source',async()=>true,{deadlineAt:Date.now()+30000});t.after(()=>source.close());
 const stream=source.openFile('sub/file')[Symbol.asyncIterator]();await stream.next();
 await fs.rename(join(root,'source/sub'),join(root,'outside'));await fs.symlink(join(root,'outside'),join(root,'source/sub'));
 await assert.rejects(stream.next(),{code:'unsafe_path'});
});

test('nested and shared mount ancestors remain compatible with legacy JSON extraction',{skip:!linux},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-direct-mounts-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(join(root,'tree'));await fs.writeFile(join(root,'tree','file'),'tree');await fs.writeFile(join(root,'one'),'one');await fs.writeFile(join(root,'two'),'two');
 const {packEntries}=await import('./backup-stream-codecs.mjs'),{createProcessors}=await import('./backup-processors.mjs'),{privateData}=await import('./backup-sources.mjs');
 const {entity}=await import('./test-fixtures/entities.mjs');
 const bindings=[{source:{type:'directory',ext:{shareId:'share',path:'tree'}},mountPath:'nested/tree'},...['one','two'].map(path=>({source:{type:'file',ext:{input:{shareId:'share',path}}},mountPath:'docs/'+path}))];
 const ctx={uid:5,workspace:root,deadlineAt:Date.now()+30000,defer:fn=>t.after(fn),report:()=>{}};
 const shares={resolve:async()=>({path:root}),authorize:async()=>true},chunks=[];
 for await(const b of packEntries(direct.sourceEntries(bindings,shares,ctx),ctx))chunks.push(b);
 const bytes=Buffer.concat(chunks),archive=JSON.parse(bytes);assert.equal(archive.entries.filter(e=>e.path==='docs').length,1);
 const file=join(root,'archive');await fs.writeFile(file,bytes);
 const restored=await createProcessors().process({id:'unpack',revision:1,...entity('archive',{format:'json',direction:'unpack'})},privateData('blob',{path:file}),ctx);
 assert.equal(await fs.readFile(join(restored.handle.root,'docs/two'),'utf8'),'two');assert.equal(await fs.readFile(join(restored.handle.root,'nested/tree/file'),'utf8'),'tree');
});
