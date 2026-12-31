import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'dns-packet';
import {createSocket} from 'node:dgram';
import {createMdnsCandidates,parseWsdCandidates,discoverAnnouncements} from './backup-lan-announcements.mjs';
const packet=answers=>dns.encode({type:'response',answers});
test('mDNS associates PTR, SRV and multiple A records across packets and requests missing records',()=>{
 const found=[],queries=[],read=createMdnsCandidates(c=>found.push(c),(name,type)=>queries.push({name,type}));
 read(packet([{name:'_smb._tcp.local',type:'PTR',ttl:120,data:'Office NAS._smb._tcp.local'}]));
 read(packet([{name:'Office NAS._smb._tcp.local',type:'SRV',ttl:120,data:{target:'office.local',port:1445,priority:0,weight:0}}]));
 const addresses=packet([{name:'office.local',type:'A',ttl:120,data:'192.168.1.8'},{name:'office.local',type:'A',ttl:120,data:'192.168.1.9'}]);read(addresses);read(addresses);
 assert.deepEqual(found,[{host:'192.168.1.8',port:1445,name:'Office NAS',source:'mdns'},{host:'192.168.1.9',port:1445,name:'Office NAS',source:'mdns'}]);
 assert.deepEqual(queries,[{name:'Office NAS._smb._tcp.local',type:'SRV'},{name:'office.local',type:'A'}]);
});
test('mDNS ignores unrelated records, withdrawal and malformed or cyclic pointer packets',()=>{
 const found=[],read=createMdnsCandidates(c=>found.push(c),()=>{});
 read(packet([{name:'wrong._http._tcp.local',type:'SRV',ttl:120,data:{target:'wrong.local',port:80,priority:0,weight:0}},{name:'wrong.local',type:'A',ttl:120,data:'192.168.1.9'}]));
 read(packet([{name:'_smb._tcp.local',type:'PTR',ttl:0,data:'Gone._smb._tcp.local'}]));
 const bad=Buffer.alloc(20);bad.writeUInt16BE(1,6);bad[12]=0xc0;bad[13]=12;read(bad);read(Buffer.alloc(65536));read(Buffer.from([1,2,3]));assert.deepEqual(found,[]);
});
function wsd({relates='urn:uuid:query',xaddrs='http://192.168.1.7:5357/device',types='pub:Computer',extra=''}={}){
 return Buffer.from(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:pub="http://schemas.microsoft.com/windows/pub/2005/07"><s:Header><a:RelatesTo>${relates}</a:RelatesTo></s:Header><s:Body><d:ProbeMatches><d:ProbeMatch><d:Types>${types}</d:Types><d:XAddrs>${xaddrs}</d:XAddrs>${extra}</d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>`);
}
const opts={messageId:'urn:uuid:query',address:'192.168.1.7',port:445};
test('WSD extracts only correlated Computer ProbeMatch addresses without metadata requests',()=>{
 assert.deepEqual(parseWsdCandidates(wsd(),opts),[{host:'192.168.1.7',port:445,name:'',source:'wsd'}]);
 assert.deepEqual(parseWsdCandidates(wsd({xaddrs:'http://192.168.1.7:5357/a http://192.168.1.8:5357/b'}),opts).map(c=>c.host),['192.168.1.7','192.168.1.8']);
 assert.deepEqual(parseWsdCandidates(wsd({relates:'unrelated'}),opts),[]);assert.deepEqual(parseWsdCandidates(wsd({types:'pub:Printer'}),opts),[]);
 assert.deepEqual(parseWsdCandidates(wsd({extra:'<d:Scopes>p=SECRET</d:Scopes>'}),opts)[0],{host:'192.168.1.7',port:445,name:'',source:'wsd'});
});
test('WSD refuses malformed XML, entities and excessive depth',()=>{
 for(const b of [Buffer.from('<broken>'),Buffer.from('<!DOCTYPE x [<!ENTITY secret SYSTEM "file:///etc/passwd">]><x>&secret;</x>'),Buffer.from('<a>'.repeat(100)+'</a>'.repeat(100)),Buffer.alloc(65537)])assert.deepEqual(parseWsdCandidates(b,opts),[]);
});
test('automatic discovery with no eligible interfaces exits without network traffic and abort is clean',async()=>{
 const warnings=[],c=new AbortController();c.abort();await discoverAnnouncements({signal:c.signal,onCandidate:()=>assert.fail(),onWarning:w=>warnings.push(w),interfaces:()=>({}),durationMs:5});
 await discoverAnnouncements({onCandidate:()=>assert.fail(),onWarning:w=>warnings.push(w),interfaces:()=>({}),durationMs:5});assert.ok(warnings.includes('discovery_no_interface'));
});
test('real UDP discovery returns candidates and closes every socket on cancellation',async t=>{
 const responder=createSocket('udp4');await new Promise(r=>responder.bind(0,'127.0.0.1',r));t.after(()=>new Promise(r=>responder.close(r)));
 responder.on('message',(data,rinfo)=>{
  let response;if(data[0]===60){const id=/<a:MessageID>([^<]+)<\/a:MessageID>/.exec(data.toString())?.[1];if(!id)return;response=wsd({relates:id,xaddrs:'http://127.0.0.1:5357/device'});}
  else response=packet([{name:'_smb._tcp.local',type:'PTR',ttl:120,data:'Loopback._smb._tcp.local'},{name:'Loopback._smb._tcp.local',type:'SRV',ttl:120,data:{target:'loopback.local',port:1445,priority:0,weight:0}},{name:'loopback.local',type:'A',ttl:120,data:'127.0.0.1'}]);
  responder.send(response,rinfo.port,rinfo.address);
 });
 let closed=0;const found=[],controller=new AbortController();
 const socketFactory=options=>{
  const socket=createSocket(options),bind=socket.bind.bind(socket),send=socket.send.bind(socket);socket.on('close',()=>closed++);
  // Keep real UDP IO on loopback; no multicast leaves the test environment.
  socket.bind=(...args)=>bind(0,'127.0.0.1',args.at(-1));socket.addMembership=()=>{};socket.setMulticastInterface=()=>{};
  socket.send=(data,_port,_group,callback)=>send(data,responder.address().port,'127.0.0.1',callback);return socket;
 };
 await discoverAnnouncements({port:445,signal:controller.signal,socketFactory,interfaces:()=>({fixture:[{family:'IPv4',address:'127.0.0.1',internal:false}]}),durationMs:1000,onCandidate:c=>{found.push(c);if(new Set(found.map(c=>c.source)).size===2)controller.abort();}});
 assert.deepEqual(found.map(c=>c.source).sort(),['mdns','wsd']);assert.ok(found.every(c=>c.host==='127.0.0.1'));assert.equal(closed,2);
});
test('asynchronous UDP sends keep the selected interface until each send has completed',async t=>{
 const responder=createSocket('udp4');await new Promise(r=>responder.bind(0,'127.0.0.1',r));t.after(()=>new Promise(r=>responder.close(r)));const sent=[];
 const socketFactory=options=>{
  const socket=createSocket(options),bind=socket.bind.bind(socket),send=socket.send.bind(socket);let iface='';
  socket.bind=(...args)=>bind(0,'127.0.0.1',args.at(-1));socket.addMembership=()=>{};socket.setMulticastInterface=value=>{iface=value;};
  // Reproduce Node's deferred IP lookup before the OS reads multicast options.
  socket.send=(data,_port,_group,callback)=>{queueMicrotask(()=>{sent.push({kind:data[0]===60?'wsd':'mdns',iface});send(data,responder.address().port,'127.0.0.1',callback);});};return socket;
 };
 await discoverAnnouncements({socketFactory,interfaces:()=>({lan:[{family:'IPv4',address:'192.168.1.2',internal:false}],bridge:[{family:'IPv4',address:'172.17.0.1',internal:false}]}),durationMs:25,onCandidate:()=>{}});
 for(const kind of ['mdns','wsd'])assert.deepEqual(sent.filter(s=>s.kind===kind).map(s=>s.iface),['192.168.1.2','172.17.0.1']);
});
