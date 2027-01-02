// Run against the extracted FPK server or via stdin inside the runtime container.
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const root=resolve(process.argv[2]??'.');
for(const name of ['entity-validation','sources','processors','targets','file-transport','config-package','config-restore','workflow','gateway','openwrt','openwrt-model','openwrt-uci']){
 await import(pathToFileURL(join(root,'backup-'+name+'.mjs')));
}
for(const name of ['db-cli','db-publish','db-cleanup']){
 await fs.access(join(root,'bin',name),constants.X_OK);
}
await fs.access(join(root,'dist-fnos/index.html'));
assert.deepEqual((await fs.readdir(root)).filter(n=>n.endsWith('.test.mjs')||['scripts','tests','test-fixtures'].includes(n)),[]);
console.log('PASS packaged runtime dependencies, native publisher and UI without test fixtures');
