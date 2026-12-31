import {isIP} from 'node:net';
import {networkInterfaces} from 'node:os';
import {readFile} from 'node:fs/promises';
import {fail} from './backup-model.mjs';

export function ipv4Number(address){
 if(typeof address!=='string'||isIP(address)!==4)fail('invalid_scan_network');
 return address.split('.').reduce((n,part)=>n*256+Number(part),0);
}
export const ipv4Address=number=>[24,16,8,0].map(bits=>Math.floor(number/2**bits)%256).join('.');
export function parseCidr(value){
 if(typeof value!=='string'||!/^\d{1,3}(?:\.\d{1,3}){3}\/(?:[0-9]|[12][0-9]|3[0-2])$/.test(value))fail('invalid_scan_network');
 const [address,mask]=value.split('/'),ip=ipv4Number(address),prefix=Number(mask);
 if(prefix<16)fail('invalid_scan_network');
 const size=2**(32-prefix),base=Math.floor(ip/size)*size;
 if(base<2**24||base+size>224*2**24)fail('invalid_scan_network');
 const first=base+(prefix<31?1:0),last=base+size-1-(prefix<31?1:0);
 return {cidr:ipv4Address(base)+'/'+prefix,base,prefix,first,last,total:last-first+1};
}
export function parsePort(value){
 if(!['number','string'].includes(typeof value)||!/^\d{1,5}$/.test(String(value))||Number(value)<1||Number(value)>65535)fail('invalid_scan_port');
 return Number(value);
}
export async function networkDefaults({mode='native',cidr='',readRoutes=()=>readFile('/proc/net/route','utf8'),interfaces=networkInterfaces}={}){
 const empty={cidr:'',gateway:'',interface:'',source:'unavailable',mode};
 if(!['native','host','bridge'].includes(mode))fail('invalid_scan_network');
 if(cidr)return {...empty,cidr:parseCidr(cidr).cidr,source:'configured'};
 if(mode==='bridge')return empty;
 let table;try{table=await readRoutes();}catch{return empty;}
 const routes=table.split('\n').slice(1).map(line=>line.trim().split(/\s+/)).filter(c=>c.length>=8&&c[1]==='00000000'&&c[7]==='00000000'&&(parseInt(c[3],16)&3)===3&&/^[0-9A-Fa-f]{8}$/.test(c[2])&&/^\d+$/.test(c[6]));
 routes.sort((a,b)=>Number(a[6])-Number(b[6])||a[0].localeCompare(b[0]));
 const entries=interfaces();
 for(const route of routes){
  const gateway=route[2].match(/../g).reverse().map(hex=>parseInt(hex,16)).join('.');
  for(const address of entries[route[0]]??[]){
   if(!['IPv4',4].includes(address.family)||address.internal)continue;
   try{
    const mask=ipv4Number(address.netmask).toString(2).padStart(32,'0');if(!/^1+0*$/.test(mask))continue;
    const prefix=mask.indexOf('0')===-1?32:mask.indexOf('0');
    const network=parseCidr(address.address+'/'+prefix),number=ipv4Number(gateway);
    if(number<network.base||number>=network.base+2**(32-prefix))continue;
    return {cidr:network.cidr,gateway,interface:route[0],source:'gateway',mode};
   }catch{/* An unusable route must not hide the next eligible LAN route. */}
  }
 }
 return empty;
}
