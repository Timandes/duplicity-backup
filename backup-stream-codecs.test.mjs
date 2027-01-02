import test from 'node:test';import assert from 'node:assert/strict';import {Readable} from 'node:stream';
import * as codec from './backup-stream-codecs.mjs';import {decodeConfigPackage} from './backup-config-package.mjs';
const ctx=()=>({deadlineAt:Date.now()+30000,signal:new AbortController().signal});
async function collect(bytes){const chunks=[];for await(const b of bytes)chunks.push(b);return Buffer.concat(chunks);}
test('streaming JSON archives keep the legacy format and unknown-size files without intermediate buffers',async()=>{
 let pulls=0;const entries=(async function*(){yield {type:'directory',path:'目录'};yield {type:'file',path:'目录/a',open:async function*(){for(const x of ['a','bc','d','efg']){pulls++;yield Buffer.from(x);}}};})();
 const bytes=await collect(codec.packEntries(entries,ctx()));assert.equal(pulls,4);
 assert.deepEqual(JSON.parse(bytes),{version:1,entries:[{type:'directory',path:'目录'},{type:'file',path:'目录/a',data:Buffer.from('abcdefg').toString('base64')}]});
 const restored=[];for await(const e of codec.unpackEntries(Readable.from([...bytes].map(b=>Buffer.from([b]))),ctx()))restored.push([e.path,e.type,e.open?(await collect(e.open())).toString():null]);
 assert.deepEqual(restored,[['目录','directory',null],['目录/a','file','abcdefg']]);
});
test('unknown-length streams compress and encrypt compatibly, authenticate before success and propagate source failures',async()=>{
 const input={kind:'files',configuration:{schemaVersion:3,settings:{scheduledConcurrency:2},sources:[],processors:[],targets:[],tasks:[],generations:[],remoteConfigs:[],rcloneDefinitions:[]}};
 const steps=[{type:'archive',ext:{direction:'pack'}},{type:'compression',ext:{direction:'compress',level:6}},{type:'encryption',ext:{direction:'encrypt',credential:'PRIVATE'}}];
 const data=await codec.transformStream(input,steps,ctx());const bytes=await collect(data.bytes);assert.deepEqual(await decodeConfigPackage(bytes,'PRIVATE'),input.configuration);
 const decoded=await codec.decryptStream([bytes],'PRIVATE',ctx());const plain=await collect(codec.zlibStream(decoded.bytes,'decompress',ctx()));assert.equal(JSON.parse(plain).version,1);
 const bad=Buffer.from(bytes);bad[bad.length-1]^=1;const broken=await codec.decryptStream([bad],'PRIVATE',ctx());await assert.rejects(collect(broken.bytes),{code:'invalid_package'});
 const failing=async function*(){yield Buffer.from('first');throw Object.assign(Error(),{code:'source_failed'});};await assert.rejects(collect(codec.zlibStream(failing(),'compress',ctx())),{code:'source_failed'});
});
test('an archive producer does not read the whole file while its consumer is paused',async()=>{
 let read=0;const entries=(async function*(){yield {type:'file',path:'large',open:async function*(){for(let i=0;i<10000;i++){read++;yield Buffer.alloc(65536);}}};})();
 const iterator=codec.packEntries(entries,ctx())[Symbol.asyncIterator]();for(let i=0;i<6;i++)await iterator.next();assert.ok(read<10);await iterator.return();assert.ok(read<10);
});
