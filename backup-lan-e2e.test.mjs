import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startDiscoveryUiFixture} from './scripts/check-lan-discovery-ui.mjs';

test('real loopback SMB discovery can create a credentialed Remote without a target or backup',async t=>{
 const fixture=await startDiscoveryUiFixture();t.after(()=>fixture.close());
 const origin=new URL(fixture.url).origin,base=fixture.url+'api/';
 const status=await fetch(base+'status'),csrf=status.headers.get('X-DB-CSRF'),instance=(await status.json()).configurationInstance;
 const post=(path,body)=>fetch(base+path,{method:'POST',headers:{Origin:origin,'X-DB-CSRF':csrf,'X-DB-Instance':instance,'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await (await fetch(base+'rclone/discovery')).json()).job,null);
 const accepted=await post('rclone/discovery',{cidr:'127.0.0.1/32',port:fixture.smbPort});assert.equal(accepted.status,200);
 let snapshot;const deadline=Date.now()+10000;
 do{snapshot=await (await fetch(base+'rclone/discovery')).json();if(snapshot.job.status==='completed')break;assert.ok(Date.now()<deadline,'scan must finish');await delay(25);}while(true);
 assert.equal(snapshot.job.processed,1);assert.equal(snapshot.job.total,1);assert.equal(snapshot.job.results.length,1);
 const found=snapshot.job.results[0];assert.equal(found.host,'127.0.0.1');assert.equal(found.port,fixture.smbPort);assert.deepEqual(found.sources,['mdns','scan']);
 const config=await (await fetch(base+'rclone/remotes')).json();const body={name:'created-from-discovery',fields:{type:'smb',host:found.host,port:String(found.port),user:'fixture-user',pass:'FICTIONAL-PASSWORD'},expectedRevision:config.revision};
 assert.equal((await post('rclone/remotes',body)).status,409);const saved=await post('rclone/remotes',body);assert.equal(saved.status,200);const result=await saved.json();
 assert.ok(result.remotes[0].secretFields.includes('pass'));assert.equal(JSON.stringify(result).includes('FICTIONAL-PASSWORD'),false);
 const stored=await fs.readFile(join(fixture.root,'state','rclone.conf'),'utf8');assert.match(stored,/fixture-obscured/);assert.ok(!stored.includes('FICTIONAL-PASSWORD'));
 assert.deepEqual(await (await fetch(base+'tasks')).json(),[]);assert.deepEqual(await (await fetch(base+'targets')).json(),[]);
});
