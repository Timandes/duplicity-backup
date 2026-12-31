import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as next} from 'node:timers/promises';
import {createLanDiscovery} from './backup-lan-discovery.mjs';
async function until(check){const end=Date.now()+2000;while(!check()){if(Date.now()>end)throw Error('Timed out waiting for scan');await next();}}
const done=service=>until(()=>['completed','failed','cancelled'].includes(service.current().job?.status));
test('reading defaults/current never probes and invalid scan input is refused',async t=>{
 let probes=0;const s=createLanDiscovery({defaults:async()=>({cidr:'10.0.0.0/24'}),discover:async()=>{},probe:async()=>{probes++;return true;}});t.after(()=>s.close());
 assert.equal((await s.defaults()).cidr,'10.0.0.0/24');assert.deepEqual(s.current(),{job:null,previous:null});assert.equal(probes,0);
 for(const body of [{cidr:'10.0.0.0/15',port:445},{cidr:'10.0.0.1/32',port:true},{cidr:'10.0.0.1/32',port:null},{cidr:'10.0.0.1/32',port:445,username:'secret'}])assert.throws(()=>s.start(body));assert.equal(probes,0);
});
test('announcement candidates are constrained, deduplicated and merged with a complete scan',async t=>{
 const seen=[];let discoveryEnded=false;
 const s=createLanDiscovery({discover:async({onCandidate})=>{
  for(const c of [{host:'192.168.1.1',port:1445,name:'NAS',source:'mdns'},{host:'192.168.1.1',port:1445,name:'NAS duplicate',source:'wsd'},{host:'192.168.1.9',port:445,source:'mdns'},{host:'192.168.1.0',port:445,source:'mdns'},{host:'192.168.1.3',port:445,source:'mdns'}])onCandidate(c);discoveryEnded=true;
 },probe:async({host,port})=>{if(port===445)assert.equal(discoveryEnded,true);seen.push(host+':'+port);return host==='192.168.1.1';}});t.after(()=>s.close());
 s.start({cidr:'192.168.1.0/30',port:445});await done(s);const {job}=s.current();assert.equal(job.status,'completed');assert.equal(job.total,2);assert.equal(job.processed,2);
 assert.deepEqual(seen.sort(),['192.168.1.1:1445','192.168.1.1:445','192.168.1.2:445']);assert.equal(job.results.length,2);
 assert.deepEqual(job.results.find(r=>r.port===1445).sources,['mdns','wsd']);assert.ok(!JSON.stringify(job).includes('username'));
});
test('announcement probes and deep scans obey the shared concurrency limit',async t=>{
 let active=0,peak=0,calls=0;
 const s=createLanDiscovery({concurrency:3,discover:async({onCandidate})=>{for(let port=1400;port<1420;port++)onCandidate({host:'10.0.0.1',port,source:'mdns'});},probe:async()=>{active++;peak=Math.max(peak,active);calls++;await next();active--;return true;}});t.after(()=>s.close());
 s.start({cidr:'10.0.0.1/32',port:445});await done(s);assert.equal(peak,3);assert.equal(active,0);assert.equal(calls,21);assert.equal(s.current().job.processed,1);
});
test('stop waits for in-flight probes, repeated start reuses the active job and late callbacks stay inert',async t=>{
 let late,open=0,discoveries=0;
 const s=createLanDiscovery({discover:async({onCandidate,signal})=>{discoveries++;late=onCandidate;onCandidate({host:'10.0.0.1',port:445,source:'mdns'});await new Promise(r=>signal.addEventListener('abort',r,{once:true}));},probe:({signal})=>new Promise(r=>{open++;signal.addEventListener('abort',()=>{setImmediate(()=>{open--;r(false);});},{once:true});})});t.after(()=>s.close());
 const first=s.start({cidr:'10.0.0.1/32',port:445});await until(()=>open===1);
 assert.equal(s.start({cidr:'10.0.0.2/32',port:1445}).job.id,first.job.id);assert.equal(discoveries,1);
 const stopping=s.stop({id:first.job.id});assert.equal(s.current().job.status,'stopping');await stopping;assert.equal(open,0);assert.equal(s.current().job.status,'cancelled');
 late({host:'10.0.0.1',port:9999,source:'mdns'});assert.equal(s.current().job.results.length,0);
 const nextJob=s.start({cidr:'10.0.0.1/32',port:445});await assert.rejects(s.stop({id:first.job.id}),{code:'scan_changed'});assert.equal(s.current().job.id,nextJob.job.id);await s.stop({id:nextJob.job.id});
});
test('a discovery error does not skip the scan and only the previous round is retained',async t=>{
 const s=createLanDiscovery({discover:async()=>{throw Error('multicast down');},probe:async()=>true});t.after(()=>s.close());
 const a=s.start({cidr:'10.0.0.1/32',port:445});await done(s);assert.equal(s.current().job.status,'completed');assert.deepEqual(s.current().job.warnings,['discovery_multicast_unavailable']);
 s.start({cidr:'10.0.0.2/32',port:445});await done(s);assert.equal(s.current().previous.id,a.job.id);
 const b=s.current().job;s.start({cidr:'10.0.0.3/32',port:445});await done(s);assert.equal(s.current().previous.id,b.id);assert.equal(s.current().previous.results[0].host,'10.0.0.2');
 const snapshot=s.current();snapshot.job.results.length=0;assert.equal(s.current().job.results.length,1);
 await s.close();assert.throws(()=>s.start({cidr:'10.0.0.4/32',port:445}),{code:'operation_interrupted'});
});
test('an announcement storm cannot consume the probe reserved for the selected scan port',async t=>{
 const visited=[];const s=createLanDiscovery({discover:async({onCandidate})=>{for(let port=10000;port<14096;port++)onCandidate({host:'127.0.0.1',port,source:'mdns'});},probe:async({port})=>{visited.push(port);return false;}});t.after(()=>s.close());
 s.start({cidr:'127.0.0.1/32',port:445});await done(s);assert.ok(visited.includes(445));assert.equal(s.current().job.processed,1);assert.ok(visited.length<=2049);
});
