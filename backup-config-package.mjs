import {createCipheriv,createDecipheriv,randomBytes,scrypt} from 'node:crypto';
import {gzip,gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {fail} from './backup-model.mjs';
import {validatePrivateSnapshot} from './backup-store.mjs';

const derive=promisify(scrypt),compress=promisify(gzip),decompress=promisify(gunzip);
const magic=Buffer.from([0x44,0x42,0x50,0x4b,1]); // DBPK v1
const prefixSize=magic.length+4,headerLimit=4096,tagSize=16;
export const archiveLimit=64*1024*1024;
const compressedLimit=archiveLimit+1024*1024;
export const packageLimit=prefixSize+headerLimit+compressedLimit+tagSize;

const invalid=()=>fail('invalid_package');
export function checkSize(length,limit=archiveLimit){
  if(length>limit)fail('size_limit',413);
}
export function requirePassword(password){
  if(typeof password!=='string'||!password.length||Buffer.byteLength(password)>4096||!password.isWellFormed())fail('credential_missing');
}
export function deriveKey(password,salt){
  return derive(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
}

// Canonical compact UTF-8 JSON. Re-encoding rejects duplicate keys, ambiguous
// escapes, malformed UTF-8, a leading BOM and trailing bytes.
export function parseArchiveJson(bytes){
  checkSize(bytes.length);
  try{
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(bytes.equals(Buffer.from(JSON.stringify(value))))return value;
  }catch{}
  invalid();
}

export function serializeConfig(snapshot){
  validatePrivateSnapshot(snapshot);
  // Validate each bounded row before allocating the complete JSON document.
  let size=0;
  for(const rows of Object.values(snapshot)){
    if(Array.isArray(rows))for(const row of rows)checkSize(size+=Buffer.byteLength(JSON.stringify(row)));
  }
  const text=JSON.stringify(snapshot);
  checkSize(Buffer.byteLength(text));
  return Buffer.from(text);
}

export function configArchive(snapshot){
  const json=serializeConfig(snapshot),prefix=Buffer.from('{"version":1,"configuration":');
  checkSize(prefix.length+json.length+1);
  return Buffer.concat([prefix,json,Buffer.from('}')]);
}

export function unpackConfigArchive(bytes){
  const archive=parseArchiveJson(bytes);
  if(archive?.version!==1||Object.keys(archive).length!==2)invalid();
  try{return validatePrivateSnapshot(archive.configuration);}
  catch{invalid();}
}

export async function compressBlob(bytes,level){
  checkSize(bytes.length);
  try{return await compress(bytes,{level,maxOutputLength:compressedLimit});}
  catch{invalid();}
}

export async function decompressBlob(bytes){
  checkSize(bytes.length,compressedLimit);
  try{
    const {buffer,engine}=await decompress(bytes,{maxOutputLength:archiveLimit,info:true});
    if(engine.bytesWritten===bytes.length)return buffer;
  }catch(error){
    if(error.code==='ERR_BUFFER_TOO_LARGE')fail('size_limit',413);
  }
  invalid();
}

function validateCodec(content,compression){
  if(!['configuration','files'].includes(content)||!['none','gzip'].includes(compression))invalid();
}

export async function sealEnvelope(bytes,password,{content,compression}){
  requirePassword(password);
  validateCodec(content,compression);
  checkSize(bytes.length,compression==='none'?archiveLimit:compressedLimit);
  const salt=randomBytes(16),nonce=randomBytes(12);
  const header=Buffer.from(JSON.stringify({content,compression,salt:salt.toString('base64'),nonce:nonce.toString('base64')}));
  const prefix=Buffer.alloc(prefixSize);
  magic.copy(prefix);
  prefix.writeUInt32BE(header.length,magic.length);
  const aad=Buffer.concat([prefix,header]);
  let key;
  try{
    key=await deriveKey(password,salt);
    const cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:tagSize});
    cipher.setAAD(aad);
    return Buffer.concat([aad,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
  }catch{invalid();}
  finally{key?.fill(0);}
}

function binaryField(text,size){
  if(typeof text!=='string')invalid();
  const bytes=Buffer.from(text,'base64');
  if(bytes.length!==size||bytes.toString('base64')!==text)invalid();
  return bytes;
}

export async function openEnvelope(input,password,expectedContent){
  requirePassword(password);
  if(!Buffer.isBuffer(input))invalid();
  checkSize(input.length,packageLimit);
  if(input.length<prefixSize||!input.subarray(0,magic.length).equals(magic))invalid();
  const length=input.readUInt32BE(magic.length);
  checkSize(length,headerLimit);
  const start=prefixSize+length,end=input.length-tagSize;
  if(start>=end)invalid();
  const header=parseArchiveJson(input.subarray(prefixSize,start));
  if(!header||Object.keys(header).length!==4)invalid();
  const {content,compression}=header;
  validateCodec(content,compression);
  if(expectedContent&&content!==expectedContent)invalid();
  checkSize(end-start,compression==='none'?archiveLimit:compressedLimit);
  const salt=binaryField(header.salt,16),nonce=binaryField(header.nonce,12);
  // Pin the bytes used to interpret the header across asynchronous derivation.
  const aad=Buffer.from(input.subarray(0,start));
  let key;
  try{
    key=await deriveKey(password,salt);
    const decipher=createDecipheriv('aes-256-gcm',key,nonce,{authTagLength:tagSize});
    decipher.setAAD(aad);
    decipher.setAuthTag(input.subarray(end));
    const bytes=Buffer.concat([decipher.update(input.subarray(start,end)),decipher.final()]);
    return {bytes,content,compression};
  }catch{invalid();}
  finally{key?.fill(0);}
}

export async function encodeConfigPackage(snapshot,password,{compression='gzip'}={}){
  requirePassword(password);
  validateCodec('configuration',compression);
  const bytes=configArchive(snapshot);
  return sealEnvelope(compression==='gzip'?await compressBlob(bytes):bytes,password,{content:'configuration',compression});
}

export async function decodeConfigPackage(input,password){
  const {bytes,compression}=await openEnvelope(input,password,'configuration');
  return unpackConfigArchive(compression==='gzip'?await decompressBlob(bytes):bytes);
}
