import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCidr,ipv4Number,ipv4Address,networkDefaults,parsePort} from './backup-lan-network.mjs';

test('CIDR normalizes host bits and counts all usable addresses including /31 and /32',()=>{
 const n=parseCidr('192.168.4.19/24');assert.equal(n.cidr,'192.168.4.0/24');assert.equal(n.total,254);
 assert.equal(ipv4Address(n.first),'192.168.4.1');assert.equal(ipv4Address(n.last),'192.168.4.254');
 assert.equal(parseCidr('10.0.0.9/31').total,2);assert.equal(ipv4Address(parseCidr('10.0.0.9/31').first),'10.0.0.8');
 assert.equal(parseCidr('127.0.0.1/32').total,1);assert.equal(parseCidr('10.1.0.0/16').total,65534);
 assert.equal(ipv4Number('192.168.4.19'),3232236563);assert.equal(ipv4Address(3232236563),'192.168.4.19');
});
test('CIDR and port validation rejects malformed, oversized and non-unicast inputs before probing',()=>{
 for(const cidr of ['',null,{},'10.0.0.0/15','10.0.0.1/33','300.1.1.1/24','010.0.0.1/24','::1/128','224.1.1.1/24','0.0.0.0/24','255.255.255.255/32'])assert.throws(()=>parseCidr(cidr),{code:'invalid_scan_network'});
 for(const port of [0,65536,-1,1.5,true,{},'4e2',' 445',''])assert.throws(()=>parsePort(port),{code:'invalid_scan_port'});
 assert.equal(parsePort('445'),445);assert.equal(parsePort(65535),65535);
});
const interfaces=()=>({eth0:[{family:'IPv4',address:'192.168.8.7',netmask:'255.255.254.0',internal:false}],eth1:[{family:'IPv4',address:'10.2.1.5',netmask:'255.255.255.0',internal:false}]});
const routes='Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT\neth0 00000000 0108A8C0 0003 0 0 50 00000000 0 0 0\neth1 00000000 0101020A 0003 0 0 100 00000000 0 0 0\n';
test('gateway default uses the lowest route metric and the real interface netmask',async()=>{
 const result=await networkDefaults({mode:'host',readRoutes:async()=>routes,interfaces});
 assert.equal(result.cidr,'192.168.8.0/23');assert.equal(result.gateway,'192.168.8.1');assert.equal(result.interface,'eth0');assert.equal(result.source,'gateway');
});
test('bridge does not pretend its internal gateway is LAN and configured CIDR takes precedence',async()=>{
 const deps={mode:'bridge',readRoutes:async()=>{throw Error('must not read container routes');},interfaces};
 assert.equal((await networkDefaults(deps)).cidr,'');
 const configured=await networkDefaults({...deps,cidr:'10.42.3.4/24'});assert.equal(configured.cidr,'10.42.3.0/24');assert.equal(configured.source,'configured');
 assert.equal((await networkDefaults({mode:'native',interfaces,readRoutes:async()=>{throw Error('unavailable');}})).cidr,'');
});
test('invalid masks and routes without an eligible matching interface are ignored',async()=>{
 const result=await networkDefaults({mode:'host',readRoutes:async()=>routes,interfaces:()=>({eth0:[{family:'IPv4',address:'192.168.8.7',netmask:'255.0.255.0',internal:false}]})});
 assert.equal(result.cidr,'');
});
test('VPN half-default routes cannot override the actual default gateway subnet',async()=>{
 const vpn=routes+'tun0 00000000 0100080A 0003 0 0 0 00000080 0 0 0\n';
 const result=await networkDefaults({mode:'host',readRoutes:async()=>vpn,interfaces:()=>({...interfaces(),tun0:[{family:'IPv4',address:'10.8.0.5',netmask:'255.255.255.0',internal:false}]})});
 assert.equal(result.cidr,'192.168.8.0/23');assert.equal(result.interface,'eth0');
});
