import {Socket,isIP} from 'node:net';
import {randomBytes} from 'node:crypto';

const dialects=[0x0202,0x0210,0x0300,0x0302],maxFrame=65536;
function negotiate(){
 const request=Buffer.alloc(112);request.writeUIntBE(request.length-4,1,3);
 Buffer.from('fe534d42','hex').copy(request,4);request.writeUInt16LE(64,8);request.writeUInt16LE(1,18);
 request.writeUInt16LE(36,68);request.writeUInt16LE(dialects.length,70);request.writeUInt16LE(1,72);
 randomBytes(16).copy(request,80);dialects.forEach((dialect,index)=>request.writeUInt16LE(dialect,104+index*2));return request;
}
function validResponse(frame){
 if(frame.length<132||frame.toString('hex',4,8)!=='fe534d42'||frame.readUInt16LE(8)!==64)return false;
 if(frame.readUInt32LE(12)!==0||frame.readUInt16LE(16)!==0||(frame.readUInt32LE(20)&1)!==1||frame.readUInt32LE(24)!==0||frame.readBigUInt64LE(28)!==0n)return false;
 if(frame.readUInt16LE(68)!==65||!dialects.includes(frame.readUInt16LE(72)))return false;
 const offset=frame.readUInt16LE(124),length=frame.readUInt16LE(126);
 return !length||offset>=128&&offset+length<=frame.length-4;
}
export function probeSmb({host,port,signal,timeoutMs=2000}){
 if(isIP(host)!==4||!Number.isInteger(port)||port<1||port>65535||signal?.aborted)return Promise.resolve(false);
 return new Promise(resolve=>{
  const socket=new Socket();let data=Buffer.alloc(0),settled=false,result=false;
  const finish=value=>{if(settled)return;settled=true;result=value;clearTimeout(timer);signal?.removeEventListener('abort',cancel);socket.destroy();};
  const cancel=()=>finish(false),timer=setTimeout(cancel,timeoutMs);
  signal?.addEventListener('abort',cancel,{once:true});
  socket.once('close',()=>{if(!settled)finish(false);resolve(result);});socket.once('error',cancel);socket.once('end',()=>{if(!settled)finish(false);});
  socket.on('data',chunk=>{
   if(settled)return;if(data.length+chunk.length>maxFrame+4)return finish(false);data=Buffer.concat([data,chunk]);
   if(data.length<4)return;const length=data.readUIntBE(1,3);if(data[0]!==0||length<128||length>maxFrame)return finish(false);
   if(data.length>=length+4)finish(validResponse(data.subarray(0,length+4)));
  });
  socket.once('connect',()=>{if(!settled)socket.write(negotiate());});
  socket.connect({host,port});if(signal?.aborted)cancel();
 });
}
