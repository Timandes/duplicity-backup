import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
test('package has independent identity, one node dependency and nonconflicting CLI link',async()=>{
 const manifest=await fs.readFile('packages/duplicity-backup/manifest','utf8');assert.match(manifest,/^appname=duplicity-backup$/m);assert.match(manifest,/^install_dep_apps=nodejs_v22$/m);assert.doesNotMatch(manifest,/pbs|cn\.timandes\.fnos\.duplicity|rclone/i);
 const resource=JSON.parse(await fs.readFile('packages/duplicity-backup/config/resource','utf8'));assert.deepEqual(resource['usr-local-linker'].bin,['bin/duplicity-backup-cli']);assert.deepEqual(resource['api-scope'],['trim.file.sharedAccess','trim.file.userAcl']);
 const ui=JSON.parse(await fs.readFile('packages/duplicity-backup/app/ui/config','utf8'));assert.equal(ui['.url']['duplicity-backup.main'].gatewaySocket,'duplicity-backup.sock');
});
test('upgrade preserves state, uninstall requires application-specific confirmation',async()=>{
 const uninstall=await fs.readFile('packages/duplicity-backup/cmd/uninstall_init','utf8');assert.match(uninstall,/UPGRADE/);assert.doesNotMatch(uninstall,/rm -rf/);
 const lifecycle=await fs.readFile('backup-lifecycle.mjs','utf8');assert.match(lifecycle,/DB_UNINSTALL_CONFIRM/);assert.doesNotMatch(lifecycle,/proxmox|PBS/);
});

test('browser module graph includes only shared validation and Remote schemas from the server tree',async()=>{
 const {build}=await import('vite');
 const result=await build({logLevel:'silent',build:{write:false}});
 const ids=result.output.filter(file=>file.type==='chunk').flatMap(chunk=>Object.keys(chunk.modules));
 const fromRoot=ids.filter(id=>id.startsWith(process.cwd()+'/')).map(id=>id.slice(process.cwd().length+1));
 assert.deepEqual(fromRoot.filter(id=>/^backup-[^/]+\.mjs$/.test(id)).sort(),['backup-entity-validation.mjs','backup-rclone-schema.mjs']);
 assert(!fromRoot.some(id=>/^(node_modules\/node-cron|test-fixtures|demo|prototype)\//.test(id)));
});
