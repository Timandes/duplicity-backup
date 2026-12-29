import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCollections} from './backup-collections.mjs';
const record=`INFO 3 \nbackend LocalBackend\narchive-dir /private/cache\nchain-no-sig 0\n full 20261210T010000Z 1 noenc\n inc 20261211T010000Z 1 noenc\nchain-complete\n full 20261212T010000Z 2 enc\norphaned-sets-num 1\nincomplete-sets-num 0\n. Collection status\n\n`;
test('machine records return intact primary and older chains only',()=>{const p=parseCollections(record);assert.equal(p.length,3);assert.equal(p[1].type,'incremental');assert.equal(p[2].time,'2026-12-12T01:00:00.000Z');assert.equal(p[0].chain,p[1].chain);});
test('empty repository is valid, arbitrary output and invalid chain order fail closed',()=>{
 assert.deepEqual(parseCollections('INFO 3 \nbackend LocalBackend\narchive-dir /tmp/cache\norphaned-sets-num 0\nincomplete-sets-num 0\n. Empty\n\n'),[]);
 for(const output of ['Collection Status\n Full 2026',record.replace(' full 20261210',' inc 20261210'),record.replace('20261211T010000Z','20261209T010000Z'),record.replace('20261212T010000Z','20261312T010000Z')])assert.throws(()=>parseCollections(output),{code:'invalid_collections'});
});
test('incomplete sets, missing-volume warnings and truncated machine records cannot become recovery points',()=>{
 assert.throws(()=>parseCollections(record.replace('incomplete-sets-num 0','incomplete-sets-num 2')),{code:'invalid_collections'});
 assert.throws(()=>parseCollections(record.replace('incomplete-sets-num 1','incomplete-sets-num 0').replace(/\n\n$/,'')),{code:'invalid_collections'});
 assert.throws(()=>parseCollections('WARNING 5\n. Missing volumes\n\n'+record.replace('incomplete-sets-num 1','incomplete-sets-num 0')),{code:'invalid_collections'});
});
