import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';
import {createStore} from './backup-store.mjs';import {createWorkflow} from './backup-workflow.mjs';
async function fixture(t){const root=await fs.mkdtemp(join(os.tmpdir(),'db-review-')),calls=[],store=createStore({stateDir:join(root,'state')}),engine={stop:async()=>{},testRclone:async a=>calls.push(a)};const flow=createWorkflow({store,engine,shares:{},tempDir:join(root,'tmp')});t.after(async()=>{await flow.close();await fs.rm(root,{recursive:true,force:true});});await flow.importRclone(1000,{config:'[chosen]\ntype=sftp\nhost=old.example\nknown_hosts=old.example ssh-ed25519 OLD-KEY\n[other]\ntype=s3\nsecret_access_key=OTHER-SECRET\n',names:['chosen','other'],expectedRevision:(await flow.rcloneRemotes()).revision});return {root,flow,engine,calls,revision:(await flow.rcloneRemotes()).revision};}
test('validated Remote bytes and host key reach the probe even if live files change before invocation',async t=>{
 const f=await fixture(t);f.engine.testRclone=async args=>{await fs.writeFile(join(f.root,'state','rclone.conf'),'[chosen]\ntype=sftp\nhost=changed.example\n');assert.match(args.config,/host = old.example/);assert.match(args.config,/known_hosts = old.example ssh-ed25519 OLD-KEY/);assert.doesNotMatch(args.config,/OTHER-SECRET|\[other\]/);throw Object.assign(new Error(),{code:'cli_auth_failed'});};
 await assert.rejects(f.flow.testRclone(1000,'chosen',{expectedRevision:f.revision}),{code:'rclone_changed'});
});
test('host-key-only edits invalidate the checked revision and failed requests recheck it',async t=>{
 const f=await fixture(t),physical=await fs.readFile(join(f.root,'state','rclone.conf'),'utf8'),hostFile=/known_hosts_file = (.+)/.exec(physical)[1];
 f.engine.testRclone=async()=>{await fs.writeFile(hostFile,'old.example ssh-ed25519 REPLACED-KEY\n');throw Object.assign(new Error(),{code:'cli_tls_failed'});};
 await assert.rejects(f.flow.testRclone(1000,'chosen',{expectedRevision:f.revision}),{code:'rclone_changed'});
 const changed=await f.flow.rcloneRemotes();assert.notEqual(changed.revision,f.revision);f.calls.length=0;f.engine.testRclone=async a=>f.calls.push(a);
 await assert.rejects(f.flow.testRclone(1000,'chosen',{expectedRevision:f.revision}),{code:'rclone_changed'});assert.equal(f.calls.length,0);
});
