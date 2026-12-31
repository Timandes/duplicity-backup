import {randomUUID} from 'node:crypto';
import {keys,fail} from './backup-model.mjs';
import {parseCidr,parsePort,ipv4Address,ipv4Number,networkDefaults} from './backup-lan-network.mjs';
import {probeSmb} from './backup-smb-probe.mjs';
import {discoverAnnouncements} from './backup-lan-announcements.mjs';

const running=job=>job&&['discovering','scanning','stopping'].includes(job.status);
const timestamp=()=>new Date().toISOString();
export function createLanDiscovery({defaults,discover=discoverAnnouncements,probe=probeSmb,concurrency=64,discoveryMs=5000,probeTimeoutMs=2000,...networkOptions}={}){
 if(!Number.isInteger(concurrency)||concurrency<1||concurrency>64)throw Error('Invalid discovery concurrency');
 let job=null,previous=null,controller=null,execution=null,closed=false;
 const snapshot=()=>structuredClone({job,previous});
 async function run(current,network,abort){
  const signal=abort.signal,metadata=new Map(),tasks=[];let slots=0,announcementProbes=0;const waiters=[];
  const take=()=>slots<concurrency?(slots++,Promise.resolve()):new Promise(resolve=>waiters.push(resolve));
  const release=()=>{if(waiters.length)waiters.shift()();else slots--;};
  const warning=code=>{if(job===current&&!signal.aborted&&!current.warnings.includes(code)&&current.warnings.length<8)current.warnings.push(code);};
  function verify(candidate,source){
   if(signal.aborted||job!==current)return Promise.resolve(false);
   let address,port;try{address=ipv4Number(candidate.host);port=parsePort(candidate.port);}catch{return Promise.resolve(false);}
   if(address<network.first||address>network.last)return Promise.resolve(false);
   const key=candidate.host+':'+port;let meta=metadata.get(key);
   if(meta){if(!meta.row.name&&candidate.name)meta.row.name=String(candidate.name).replace(/[\x00-\x1f\x7f]/g,'').slice(0,120);if(!meta.row.sources.includes(source))meta.row.sources.push(source);meta.row.sources.sort();return meta.promise;}
   if(source!=='scan'&&announcementProbes>=2048)return Promise.resolve(false);
   if(source!=='scan')announcementProbes++;
   const row={host:candidate.host,port,name:String(candidate.name??'').replace(/[\x00-\x1f\x7f]/g,'').slice(0,120),sources:[source],verifiedAt:''};
   meta={row,promise:null};metadata.set(key,meta);
   meta.promise=(async()=>{
    await take();try{
     if(signal.aborted)return false;
     const valid=await probe({host:row.host,port,signal,timeoutMs:probeTimeoutMs});
     if(valid&&!signal.aborted&&job===current){row.verifiedAt=timestamp();current.results.push(row);}return valid;
    }catch{warning('discovery_probe_failed');return false;}finally{release();}
   })();return meta.promise;
  }
  try{
   if(signal.aborted)return;let accepting=true,candidateCount=0;
   try{await discover({network,port:current.port,signal,durationMs:discoveryMs,onWarning:warning,onCandidate:candidate=>{
    if(!accepting||signal.aborted||++candidateCount>4096||!candidate||!['mdns','wsd'].includes(candidate.source))return;
    tasks.push(verify(candidate,candidate.source));
   }});}catch{warning('discovery_multicast_unavailable');}finally{accepting=false;}
   await Promise.allSettled(tasks);if(signal.aborted)return;
   current.status='scanning';let cursor=network.first;
   await Promise.all(Array.from({length:Math.min(concurrency,network.total)},async()=>{
    while(!signal.aborted&&cursor<=network.last){const host=ipv4Address(cursor++);await verify({host,port:current.port},'scan');if(!signal.aborted)current.processed++;}
   }));
   if(!signal.aborted)current.status='completed';
  }catch{if(!signal.aborted){current.status='failed';warning('discovery_failed');}}
  finally{
   await Promise.allSettled(tasks);
   if(signal.aborted)current.status='cancelled';current.finishedAt=timestamp();
  }
 }
 return {
  defaults:()=>defaults?defaults():networkDefaults(networkOptions),
  current:snapshot,
  start(body){
   if(closed)fail('operation_interrupted',409);keys(body,['cidr','port'],'invalid_scan_network');
   const network=parseCidr(body.cidr),port=parsePort(Object.hasOwn(body,'port')?body.port:445);if(running(job))return snapshot();
   previous=job;job={id:randomUUID(),cidr:network.cidr,port,status:'discovering',processed:0,total:network.total,results:[],warnings:[],startedAt:timestamp(),finishedAt:null};
   controller=new AbortController();execution=run(job,network,controller);return snapshot();
  },
  async stop(body){
   keys(body,['id'],'scan_changed');if(!job||body.id!==job.id)fail('scan_changed',409);
   if(running(job)){job.status='stopping';controller.abort();await execution;}return snapshot();
  },
  async close(){closed=true;if(running(job)){job.status='stopping';controller.abort();}await execution;},
 };
}
