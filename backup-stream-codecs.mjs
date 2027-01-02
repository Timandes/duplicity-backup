import {gzipOptions} from './backup-execution-commands.mjs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createGzip,createGunzip} from 'node:zlib';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {fail} from './backup-model.mjs';
import {assertRelative} from './backup-files.mjs';
import {checkContext} from './backup-sources.mjs';
import {configArchive,deriveKey,requirePassword,parseArchiveJson} from './backup-config-package.mjs';
const magic=Buffer.from([0x44,0x42,0x50,0x4b,1]);
const invalid=()=>fail('invalid_package');

export async function* packEntries(entries,ctx){
 yield Buffer.from('{"version":1,"entries":[');let first=true;
 for await(const entry of entries){
  checkContext(ctx);assertRelative(entry.path);
  if(!first)yield Buffer.from(',');first=false;
  if(entry.type==='directory'){yield Buffer.from(JSON.stringify({type:'directory',path:entry.path}));continue;}
  if(entry.type!=='file')invalid();
  yield Buffer.from('{"type":"file","path":'+JSON.stringify(entry.path)+',"data":"');
  let carry=Buffer.alloc(0);
  for await(const chunk of entry.open()){
   checkContext(ctx);const bytes=carry.length?Buffer.concat([carry,chunk]):chunk,n=bytes.length-bytes.length%3;
   if(n)yield Buffer.from(bytes.subarray(0,n).toString('base64'));carry=Buffer.from(bytes.subarray(n));
  }
  if(carry.length)yield Buffer.from(carry.toString('base64'));yield Buffer.from('"}');
 }
 yield Buffer.from(']}');
}

// A bounded look-ahead reader. File data is never accumulated as a JSON token.
class Reader{
 constructor(input,ctx){this.iterator=input[Symbol.asyncIterator]?.()??input[Symbol.iterator]();this.buffer=Buffer.alloc(0);this.ctx=ctx;this.done=false;}
 async fill(){while(!this.buffer.length){checkContext(this.ctx);const row=await this.iterator.next();this.done=!!row.done;if(row.done)return false;this.buffer=Buffer.from(row.value);}return true;}
 async take(n){const chunks=[];let left=n;while(left){if(!await this.fill())invalid();const size=Math.min(left,this.buffer.length);chunks.push(this.buffer.subarray(0,size));this.buffer=this.buffer.subarray(size);left-=size;}return Buffer.concat(chunks,n);}
 async expect(text){if(!(await this.take(Buffer.byteLength(text))).equals(Buffer.from(text)))invalid();}
 async string(){await this.expect('"');let text='"',escaped=false;while(true){const char=(await this.take(1))[0];text+=String.fromCharCode(char);if(text.length>16384)fail('invalid_path');if(char===34&&!escaped)break;if(char===92&&!escaped)escaped=true;else escaped=false;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(text,'latin1')));}catch{invalid();}}
 async close(){await this.iterator.return?.();}
}
export async function* unpackEntries(input,ctx){
 const r=new Reader(input,ctx);
 try{
  await r.expect('{"version":1,"entries":[');let first=true;
  while(true){if(!await r.fill())invalid();if(r.buffer[0]===93){r.buffer=r.buffer.subarray(1);break;}
   if(!first)await r.expect(',');first=false;
   await r.expect('{"type":');const type=await r.string();await r.expect(',"path":');const path=await r.string();assertRelative(path);
   if(type==='directory'){await r.expect('}');yield {type,path};continue;}
   if(type!=='file')invalid();await r.expect(',"data":"');let consumed=false;
   const open=async function*(){
    if(consumed)invalid();consumed=true;let tail='';
    while(true){if(!await r.fill())invalid();const end=r.buffer.indexOf(34),n=end<0?r.buffer.length:end,part=r.buffer.subarray(0,n).toString('latin1');r.buffer=r.buffer.subarray(n);
     if(!/^[A-Za-z0-9+/=]*$/.test(part))invalid();tail+=part;
     if(end>=0){if(tail.length%4||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(tail))invalid();const bytes=Buffer.from(tail,'base64');if(bytes.toString('base64')!==tail)invalid();if(bytes.length)yield bytes;await r.expect('"}');break;}
     const size=Math.max(0,Math.floor(tail.length/4)*4-4);if(size){const token=tail.slice(0,size);if(token.includes('='))invalid();yield Buffer.from(token,'base64');tail=tail.slice(size);}
    }
   };
   yield {type,path,open};if(!consumed)invalid();
  }
  await r.expect('}');if(await r.fill())invalid();
 }finally{await r.close();}
}

export async function* zlibStream(input,direction,ctx,level){
 const source=Readable.from(input,{objectMode:false,highWaterMark:65536});
 const transform=direction==='compress'?createGzip(gzipOptions(level)):createGunzip();
 const pumping=pipeline(source,transform,{signal:ctx.signal});pumping.catch(()=>{});
 try{for await(const bytes of transform){checkContext(ctx);yield bytes;}await pumping;}
 finally{source.destroy();transform.destroy();await pumping.catch(()=>{});}
}
export async function* encryptStream(input,password,{content='files',compression='none'},ctx){
 requirePassword(password);const salt=randomBytes(16),nonce=randomBytes(12),header=Buffer.from(JSON.stringify({content,compression,salt:salt.toString('base64'),nonce:nonce.toString('base64')}));
 const prefix=Buffer.alloc(9);magic.copy(prefix);prefix.writeUInt32BE(header.length,5);const aad=Buffer.concat([prefix,header]);let key;
 try{key=await deriveKey(password,salt);const cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:16});cipher.setAAD(aad);yield aad;
  for await(const bytes of input){checkContext(ctx);const output=cipher.update(bytes);if(output.length)yield output;}
  const final=cipher.final();if(final.length)yield final;yield cipher.getAuthTag();
 }finally{key?.fill(0);}
}
export async function decryptStream(input,password,ctx){
 requirePassword(password);const r=new Reader(input,ctx);let key,closing;
 const close=()=>closing??=(async()=>{key?.fill(0);await r.close();})();
 try{
  const prefix=await r.take(9);if(!prefix.subarray(0,5).equals(magic))invalid();const size=prefix.readUInt32BE(5);if(size<1||size>4096)invalid();
  const header=await r.take(size),meta=parseArchiveJson(header);
  if(Object.keys(meta).length!==4||!['configuration','files'].includes(meta.content)||!['none','gzip'].includes(meta.compression))invalid();
  const salt=Buffer.from(meta.salt,'base64'),nonce=Buffer.from(meta.nonce,'base64');if(salt.length!==16||nonce.length!==12||salt.toString('base64')!==meta.salt||nonce.toString('base64')!==meta.nonce)invalid();
  key=await deriveKey(password,salt);const cipher=createDecipheriv('aes-256-gcm',key,nonce,{authTagLength:16});cipher.setAAD(Buffer.concat([prefix,header]));
  async function* bytes(){let tail=Buffer.alloc(0);
   try{while(await r.fill()){const chunk=tail.length?Buffer.concat([tail,r.buffer]):r.buffer;r.buffer=Buffer.alloc(0);const n=Math.max(0,chunk.length-16);if(n)yield cipher.update(chunk.subarray(0,n));tail=Buffer.from(chunk.subarray(n));}
    if(tail.length!==16)invalid();cipher.setAuthTag(tail);let final;try{final=cipher.final();}catch{invalid();}if(final.length)yield final;
   }finally{await close();}
  }
  return {bytes:bytes(),content:meta.content,compression:meta.compression,authenticated:true,close};
 }catch(e){await close();throw e;}
}
export async function transformStream(input,steps,ctx){
 // Admission only describes the output. Even a decrypt header must wait until
 // the target starts consuming; zlib can pull well beyond that header.
 let kind=input.kind,encrypted=input.encrypted===true;
 for(const {type,ext} of steps){
  checkContext(ctx);if(type==='nop')continue;
  if(type==='archive'){kind=ext.direction==='pack'?'blob':'files';encrypted=false;}
  else if(type==='encryption'){kind='blob';encrypted=ext.direction==='encrypt';}
  else if(type!=='compression')fail('execution_capability_unavailable',409);
 }
 const controller=new AbortController(),context={...ctx,signal:ctx.signal?AbortSignal.any([ctx.signal,controller.signal]):controller.signal},closers=[];
 let cleanup;
 function own(data){
  const stream=data.bytes??data.entries;if(stream?.return)closers.push(()=>stream.return());
  if(data.close)closers.push(()=>data.close());return data;
 }
 function closeResources(){return cleanup??=(async()=>{
  controller.abort();
  const settled=await Promise.allSettled(closers.reverse().map(close=>Promise.resolve().then(close)));
  const failed=settled.find(row=>row.status==='rejected'&&!['ABORT_ERR','ERR_STREAM_PREMATURE_CLOSE'].includes(row.reason?.code));
  if(failed)throw failed.reason;
 })();}
 async function build(){
  let data=own(input);
  for(const {type,ext} of steps){
   checkContext(context);if(type==='nop')continue;
   if(type==='archive'){
    data=ext.direction==='pack'?{kind:'blob',bytes:data.configuration?[configArchive(data.configuration)]:packEntries(data.entries,context),content:data.configuration?'configuration':'files',compression:'none'}
     :{kind:'files',entries:unpackEntries(data.bytes,context)};
   }else if(type==='compression')data={...data,bytes:zlibStream(data.bytes,ext.direction,context,ext.level),compression:ext.direction==='compress'?'gzip':'none'};
   else if(type==='encryption')data=ext.direction==='encrypt'?{kind:'blob',bytes:encryptStream(data.bytes,ext.credential,data,context),encrypted:true}:{kind:'blob',...await decryptStream(data.bytes,ext.credential,context)};
   else fail('execution_capability_unavailable',409);
   own(data);
  }
  return data;
 }
 const stream=(async function*(){try{const result=await build();yield* (kind==='files'?result.entries:result.bytes);}finally{await closeResources();}})();
 return {kind,...(kind==='files'?{entries:stream}:{bytes:stream,encrypted}),async close(){controller.abort();try{await stream.return();}finally{await closeResources();}}};
}
