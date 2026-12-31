import dns from 'dns-packet';
import {SaxesParser} from 'saxes';
import {createSocket} from 'node:dgram';
import {networkInterfaces} from 'node:os';
import {isIP} from 'node:net';
import {randomUUID} from 'node:crypto';

const service='_smb._tcp.local',discoveryNs='http://schemas.xmlsoap.org/ws/2005/04/discovery';
const cleanName=value=>String(value??'').replace(/[\x00-\x1f\x7f]/g,'').slice(0,120);
const lower=name=>name.toLowerCase().replace(/\.$/,'');
export function createMdnsCandidates(onCandidate,query){
 const services=new Map(),addresses=new Map(),asked=new Set(),emitted=new Set();let packets=0;
 function ask(name,type){const key=lower(name)+':'+type;if(asked.has(key)||asked.size>=256)return;asked.add(key);query(name,type);}
 return buffer=>{
  if(++packets>512||buffer.length<12||buffer.length>8192)return;
  const counts=[4,6,8,10].map(offset=>buffer.readUInt16BE(offset));if(counts.reduce((a,b)=>a+b,0)>128)return;
  let packet;try{packet=dns.decode(buffer);}catch{return;}if(packet.type!=='response')return;
  for(const record of [...packet.answers,...packet.authorities,...packet.additionals]){
   if(!record.ttl||typeof record.name!=='string')continue;const name=lower(record.name);
   if(record.type==='PTR'&&name===service&&typeof record.data==='string'&&lower(record.data).endsWith('.'+service)){
    const key=lower(record.data);if(!services.has(key)&&services.size<256)services.set(key,{label:cleanName(record.data.slice(0,-service.length-1))});ask(record.data,'SRV');
   }else if(record.type==='SRV'&&name.endsWith('.'+service)&&record.data&&typeof record.data.target==='string'&&Number.isInteger(record.data.port)&&record.data.port>0&&record.data.port<=65535){
    if(!services.has(name)&&services.size>=256)continue;
    services.set(name,{label:services.get(name)?.label??cleanName(record.name.slice(0,-service.length-1)),target:lower(record.data.target),port:record.data.port});ask(record.data.target,'A');
   }else if(record.type==='A'&&isIP(record.data)===4){
    if(!addresses.has(name)&&addresses.size>=512)continue;const set=addresses.get(name)??new Set();if(set.size<8)set.add(record.data);addresses.set(name,set);
   }
  }
  for(const s of services.values())if(s.target)for(const host of addresses.get(s.target)??[]){
   const key=host+':'+s.port;if(emitted.has(key)||emitted.size>=2048)continue;emitted.add(key);onCandidate({host,port:s.port,name:s.label,source:'mdns'});
  }
 };
}

export function parseWsdCandidates(buffer,{messageId,address,port}){
 if(buffer.length>65536||isIP(address)!==4)return [];
 const parser=new SaxesParser({xmlns:true}),stack=[],matches=[];let relates='',current=null,records=0;
 try{
  parser.on('doctype',()=>{throw Error('DOCTYPE not accepted');});parser.on('error',error=>{throw error;});
  parser.on('opentag',node=>{
   if(stack.length>=32||++records>256)throw Error('XML limit');stack.push({node,text:''});
   if(node.local==='ProbeMatch'&&node.uri===discoveryNs&&stack.at(-2)?.node.local==='ProbeMatches')current={xaddrs:'',computer:false};
  });
  parser.on('text',text=>{if(stack.length)stack.at(-1).text+=text;});
  parser.on('closetag',()=>{
   const {node,text}=stack.pop();
   if(node.local==='RelatesTo'&&['http://schemas.xmlsoap.org/ws/2004/08/addressing','http://www.w3.org/2005/08/addressing'].includes(node.uri))relates=text.trim();
   if(!current)return;
   if(node.uri===discoveryNs&&node.local==='XAddrs')current.xaddrs=text;
   if(node.uri===discoveryNs&&node.local==='Types')current.computer=text.trim().split(/\s+/).some(type=>{const [prefix,local]=type.split(':');return local==='Computer'&&parser.resolve(prefix)==='http://schemas.microsoft.com/windows/pub/2005/07';});
   if(node.uri===discoveryNs&&node.local==='ProbeMatch'){if(current.computer)matches.push(current);current=null;}
  });
  parser.write(buffer.toString('utf8')).close();
 }catch{return [];}
 if(relates!==messageId||matches.length>64)return [];
 const results=new Map();
 for(const match of matches){
  let named=false;for(const raw of match.xaddrs.trim().split(/\s+/).slice(0,16)){
   try{const url=new URL(raw);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;
    const host=isIP(url.hostname)===4?url.hostname:address,name=isIP(url.hostname)?'':cleanName(url.hostname);
    results.set(host,{host,port,name,source:'wsd'});named=true;
   }catch{/* Discovery never follows XAddr URLs. */}
  }
  if(!named)results.set(address,{host:address,port,name:'',source:'wsd'});
 }
 return [...results.values()];
}

export async function discoverAnnouncements({port=445,signal,onCandidate,onWarning=()=>{},durationMs=5000,interfaces=networkInterfaces,socketFactory=createSocket}={}){
 if(signal?.aborted)return;
 const candidates=Object.values(interfaces()).flat().filter(a=>['IPv4',4].includes(a.family)&&!a.internal&&isIP(a.address)===4).slice(0,16);
 if(!candidates.length){onWarning('discovery_no_interface');return;}
 const messageId='urn:uuid:'+randomUUID();
 const probe=Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="${discoveryNs}" xmlns:pub="http://schemas.microsoft.com/windows/pub/2005/07"><s:Header><a:Action>${discoveryNs}/Probe</a:Action><a:MessageID>${messageId}</a:MessageID><a:ReplyTo><a:Address>http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</a:Address></a:ReplyTo><a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To></s:Header><s:Body><d:Probe><d:Types>pub:Computer</d:Types></d:Probe></s:Body></s:Envelope>`);
 await new Promise(resolve=>{
  const sockets=new Set(),closing=[],sendQueues=new WeakMap();let finished=false,packets=0;
  const closeSocket=socket=>{if(!sockets.delete(socket))return;const queue=sendQueues.get(socket);if(queue)queue.items.length=0;closing.push(new Promise(done=>{socket.once('close',done);try{socket.close();}catch{done();}}));};
  const finish=()=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',finish);for(const s of [...sockets])closeSocket(s);Promise.allSettled(closing).then(()=>resolve());};
  const timer=setTimeout(finish,durationMs);signal?.addEventListener('abort',finish,{once:true});
  function socket(type){const s=socketFactory({type:'udp4',reuseAddr:true});sockets.add(s);s.on('error',()=>{if(!finished)onWarning('discovery_multicast_unavailable');closeSocket(s);});return s;}
  function send(s,data,group,destination){
   if(finished||!sockets.has(s))return;
   let queue=sendQueues.get(s);if(!queue){queue={items:[],active:false};sendQueues.set(s,queue);}
   if(queue.items.length+candidates.length>4096)return;
   queue.items.push(...candidates.map(entry=>({address:entry.address,data,group,destination})));
   function flush(){
    if(finished||!sockets.has(s)){queue.items.length=0;queue.active=false;return;}
    const item=queue.items.shift();if(!item){queue.active=false;return;}queue.active=true;
    const sent=error=>{if(error&&!finished)onWarning('discovery_multicast_unavailable');flush();};
    // Node may resolve even numeric destinations asynchronously. Keep the
    // interface fixed until the actual send completes, including followups.
    try{s.setMulticastInterface(item.address);s.send(item.data,item.destination,item.group,sent);}catch{queueMicrotask(()=>sent(true));}
   }
   if(!queue.active)flush();
  }
  const mdns=socket('mdns'),wsd=socket('wsd');
  const query=(name,type)=>{try{send(mdns,dns.encode({type:'query',questions:[{name,type}]}),'224.0.0.251',5353);}catch{}};
  const decodeMdns=createMdnsCandidates(onCandidate,query);
  mdns.on('message',data=>{if(!finished&&++packets<=1024)decodeMdns(data);});
  wsd.on('message',(data,rinfo)=>{if(finished||++packets>1024)return;for(const candidate of parseWsdCandidates(data,{messageId,address:rinfo.address,port}))onCandidate(candidate);});
  mdns.bind(5353,'0.0.0.0',()=>{if(finished){closeSocket(mdns);return;}for(const entry of candidates)try{mdns.addMembership('224.0.0.251',entry.address);}catch{onWarning('discovery_multicast_unavailable');}query(service,'PTR');});
  wsd.bind(0,'0.0.0.0',()=>{if(finished){closeSocket(wsd);return;}send(wsd,probe,'239.255.255.250',3702);});
  if(signal?.aborted)finish();
 });
}
