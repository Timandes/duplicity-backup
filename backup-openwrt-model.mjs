import {fail,keys,text} from './backup-entity-validation.mjs';
export const OPENWRT_LIMIT=4*1024*1024;
export const openWrtNames={'openwrt-dhcp-static':'OpenWrt DHCP静态绑定（SSH）','openwrt-dns-static':'OpenWrt DNS静态解析（SSH）'};
export const isOpenWrt=type=>Object.hasOwn(openWrtNames,type);
export function categoryFor(type){if(!isOpenWrt(type))fail('invalid_openwrt_configuration');return type==='openwrt-dhcp-static'?'dhcp-host':'dns-domain';}
export const fileFor=type=>type+'.json';
export function parseConnection(value,previous){
 const code='invalid_openwrt_connection';
 keys(value,['host','port','username','auth','password','privateKey','passphrase','knownHosts'],code);
 const host=text(value.host,{max:253,code});
 if(!/^[A-Za-z0-9][A-Za-z0-9.:-]*$/.test(host)||host.includes('..'))fail(code);
 const port=value.port??22,username=value.username??'root',auth=value.auth;
 if(!Number.isInteger(port)||port<1||port>65535||username!=='root'||!['password','private-key'].includes(auth))fail(code);
 const sameEndpoint=previous?.host===host&&previous.port===port,reuse=sameEndpoint&&previous.auth===auth;
 const result={host,port,username,auth};
 for(const name of ['knownHosts',...(auth==='password'?['password']:['privateKey','passphrase'])]){
  const data=value[name]??((name==='knownHosts'?sameEndpoint:reuse)?previous[name]:undefined);
  if(data===undefined&&name==='passphrase')continue;
  if(typeof data!=='string'||!data.trim()||!data.isWellFormed()||data.includes('\0')||Buffer.byteLength(data)>(name==='privateKey'?65536:name==='knownHosts'?16384:4096))fail(code);
  if(name==='knownHosts'&&!data.split('\n').some(line=>/^\S+\s+(?:ssh-|ecdsa-)[\w@.-]+\s+[A-Za-z0-9+/=]+(?:\s|$)/.test(line.trim())))fail(code);
  result[name]=data;
 }
 if(auth==='password'&&(value.privateKey!==undefined||value.passphrase!==undefined)||auth==='private-key'&&value.password!==undefined)fail(code);
 return result;
}
export function publicConnection(value){const {password,privateKey,passphrase,knownHosts,...safe}=value;return {...safe,credentialConfigured:!!(password||privateKey),hostKeyConfigured:!!knownHosts};}
export function connectionIdentity(value){const {password,privateKey,passphrase,...identity}=value;return identity;}
