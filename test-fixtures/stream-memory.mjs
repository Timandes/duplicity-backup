import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {transformStream,decryptStream,zlibStream,unpackEntries} from '../backup-stream-codecs.mjs';
const ctx={signal:new AbortController().signal,deadlineAt:Date.now()+120000};
const block=randomBytes(65536),blocks=1536,total=block.length*blocks;
let sourceBytes=0;const original=createHash('sha256');
const entries=(async function*(){yield {type:'file',path:'large.bin',open:async function*(){for(let i=0;i<blocks;i++){sourceBytes+=block.length;original.update(block);yield block;}}};})();
const steps=[{type:'archive',ext:{direction:'pack'}},{type:'compression',ext:{direction:'compress',level:1}},{type:'encryption',ext:{direction:'encrypt',credential:'synthetic-stream-key'}}];
const output=await transformStream({kind:'files',entries},steps,ctx),decoded=await decryptStream(output.bytes,'synthetic-stream-key',ctx);
const restored=createHash('sha256');let restoredBytes=0;
for await(const entry of unpackEntries(zlibStream(decoded.bytes,'decompress',ctx),ctx))for await(const b of entry.open()){restored.update(b);restoredBytes+=b.length;}
assert.equal(sourceBytes,total);assert.equal(restoredBytes,total);assert.equal(original.digest('hex'),restored.digest('hex'));
const maxRssKiB=process.resourceUsage().maxRSS;assert.ok(maxRssKiB<256*1024,'stream pipeline exceeded 256 MiB RSS: '+maxRssKiB);
console.log(JSON.stringify({sourceBytes,restoredBytes,maxRssKiB}));
