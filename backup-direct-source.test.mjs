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
