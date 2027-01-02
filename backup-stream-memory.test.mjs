import test from 'node:test';import assert from 'node:assert/strict';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
test('96 MiB unknown-length archive round-trips in a process with a 48 MiB JS heap',async()=>{
 const {stdout}=await promisify(execFile)(process.execPath,['--max-old-space-size=48','test-fixtures/stream-memory.mjs'],{timeout:120000,maxBuffer:65536});
 const result=JSON.parse(stdout);assert.equal(result.sourceBytes,96*1024*1024);assert.equal(result.restoredBytes,result.sourceBytes);assert.ok(result.maxRssKiB<256*1024);
});
