import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
test('CI installs hash-locked rclone before every real source integration',async()=>{
 const workflow=await fs.readFile('.github/workflows/check.yml','utf8');
 const install=workflow.indexOf('sudo python3 docker/install-rclone.py');
 assert.ok(install>=0,'locked rclone installer is required');
 for(const command of ['sh scripts/smoke-runtime.sh','node scripts/check-real-engine.mjs','node scripts/check-real-rclone.mjs','node scripts/check-real-directory-browser.mjs'])assert.ok(workflow.indexOf(command)>install,`${command} must use the locked rclone`);
 assert.doesNotMatch(workflow,/apt-get install[^\n]*\brclone\b/);
 const extracted=workflow.indexOf('tar -xf dist/unpacked/app.tgz'),payload=workflow.indexOf('node scripts/check-payload.mjs dist/payload/server');
 assert.ok(payload>extracted&&payload<workflow.indexOf('DB_CLI="$PWD/dist/payload/bin/duplicity-backup-worker"'),'extracted payload permissions, UI and fixture isolation must be checked before execution');
});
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
 assert.deepEqual(fromRoot.filter(id=>/^backup-[^/]+\.mjs$/.test(id)).sort(),['backup-entity-validation.mjs','backup-openwrt-model.mjs','backup-rclone-schema.mjs']);
 assert(!fromRoot.some(id=>/^(node_modules\/node-cron|test-fixtures|demo|prototype)\//.test(id)));
});

test('packaged server can import composite modules and create a full private runtime closure',async t=>{
 const {existsSync}=await import('node:fs'),{join}=await import('node:path'),{pathToFileURL}=await import('node:url'),os=await import('node:os');
 const moduleRoot=process.env.DB_MODULE_ROOT??'/opt/application';if(!existsSync(join(moduleRoot,'backup-rclone.mjs'))){t.skip('packaged server is verified in Linux/FPK acceptance');return;}
 const {createRcloneConfig}=await import(pathToFileURL(join(moduleRoot,'backup-rclone.mjs')));const {rcloneDataIdentity}=await import(pathToFileURL(join(moduleRoot,'backup-rclone-identity.mjs')));
 const directory=await fs.mkdtemp(join(os.tmpdir(),'db-packaged-composite-'));await fs.chmod(directory,0o700);const manager=createRcloneConfig({directory});t.after(async()=>{await manager.close();await fs.rm(directory,{recursive:true,force:true});});
 await manager.importConfig({config:'[s]\ntype=s3\n[crypted]\ntype=crypt\nremote=s:bucket\npassword=PACKAGED-SECRET\n[alias]\ntype=alias\nremote=crypted:',names:['s','crypted','alias'],expectedRevision:(await manager.list()).revision});
 const selected=await manager.selected('alias'),target={kind:'rclone',remote:'alias',path:'backups',config:selected.config};assert.deepEqual(selected.remotes,['alias','crypted','s']);assert.equal(JSON.stringify(rcloneDataIdentity(target.config,target.remote)).includes('PACKAGED-SECRET'),false);assert.match(await fs.readFile(await manager.runtimePath(target),'utf8'),/\[crypted\]/);assert.equal(JSON.stringify(await manager.list()).includes('PACKAGED-SECRET'),false);
});
