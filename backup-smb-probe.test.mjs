import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {probeSmb} from './backup-smb-probe.mjs';

export function smbResponse(){
 const b=Buffer.alloc(132);b.writeUIntBE(128,1,3);Buffer.from('fe534d42','hex').copy(b,4);b.writeUInt16LE(64,8);b.writeUInt16LE(1,18);b.writeUInt32LE(1,20);b.writeUInt16LE(65,68);b.writeUInt16LE(1,70);b.writeUInt16LE(0x0302,72);return b;
}
async function serverFor(t,handle){
 const sockets=new Set();const server=net.createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));socket.once('data',request=>handle(socket,request));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));});return {port:server.address().port,sockets};
}
test('SMB probe sends only a negotiate and accepts a complete fragmented SMB2 response',async t=>{
 let request;const server=await serverFor(t,(s,b)=>{request=b;const response=smbResponse();s.write(response.subarray(0,10));setTimeout(()=>s.end(response.subarray(10)),5);});
 assert.equal(await probeSmb({host:'127.0.0.1',port:server.port}),true);
 assert.equal(request.readUInt16LE(16),0);assert.equal(request.readUInt16LE(68),36);assert.equal(request.readUInt16LE(70),4);assert.equal(request.length,112);
});
test('open non-SMB ports, truncated and malformed negotiate responses are rejected',async t=>{
 const responses=[Buffer.from('HTTP/1.0 200 OK\r\n\r\n'),smbResponse().subarray(0,50),Buffer.from([0,0xff,0xff,0xff])];
 for(const mutate of [b=>b.writeUInt32LE(0xc0000022,12),b=>b.writeUInt16LE(9,16),b=>b.writeUInt32LE(0,20),b=>b.writeUInt16LE(64,68),b=>b.writeUInt16LE(0x0311,72),b=>b.writeUInt32LE(1,28)]){const b=smbResponse();mutate(b);responses.push(b);}
 for(const response of responses){const s=await serverFor(t,socket=>socket.end(response));assert.equal(await probeSmb({host:'127.0.0.1',port:s.port,timeoutMs:100}),false);}
});
test('total timeout and cancellation close in-flight connections',async t=>{
 const server=await serverFor(t,()=>{});assert.equal(await probeSmb({host:'127.0.0.1',port:server.port,timeoutMs:25}),false);
 const c=new AbortController();const promise=probeSmb({host:'127.0.0.1',port:server.port,signal:c.signal});c.abort();assert.equal(await promise,false);
 await new Promise(r=>setTimeout(r,15));assert.equal(server.sockets.size,0);
});
