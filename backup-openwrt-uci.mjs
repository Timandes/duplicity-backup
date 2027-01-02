import {isIP} from 'node:net';
import {isDeepStrictEqual as equal} from 'node:util';
import {fail,keys} from './backup-entity-validation.mjs';
import {categoryFor,OPENWRT_LIMIT} from './backup-openwrt-model.mjs';
const bad=()=>fail('invalid_openwrt_configuration');
const ident=value=>typeof value==='string'&&/^[A-Za-z0-9_]+$/.test(value);
const domain=value=>typeof value==='string'&&value.length<=253&&/^(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?\.)*[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?\.?$/.test(value);
const allowed={host:new Set(['name','mac','ip','leasetime','dns','tag','match_tag','instance','enable','duid','hostid','force','networkid','dhcp_option','dhcp_option_force','broadcast']),domain:new Set(['name','ip','instance'])};
function bounded(value){if(Buffer.byteLength(value)>OPENWRT_LIMIT)fail('size_limit',413);}

// Tokenize UCI as data. Keep source ranges so unrelated text is never emitted
// through a serializer. Quoted newlines and adjacent quoted fragments are legal.
export function parseUci(text){
 if(typeof text!=='string'||!text.isWellFormed()||text.includes('\0'))bad();bounded(text);
 const statements=[];let i=0;
 while(i<text.length){
  const start=i;const tokens=[];let token='',active=false,quote=null,done=false;
  while(i<text.length&&!done){
   const c=text[i++];
   if(quote){
    if(c===quote){quote=null;continue;}
    if(c==='\\'&&quote==='"'){if(i>=text.length)bad();token+=text[i++];}else token+=c;
   }else if(c==="'"||c==='"'){quote=c;active=true;}
   else if(c==='\\'){if(i>=text.length)bad();const next=text[i++];if(next!=='\n'){token+=next;active=true;}}
   else if(c==='#'){
    if(active){tokens.push(token);token='';active=false;}
    while(i<text.length&&text[i]!=='\n')i++;
   }else if(c==='\n'){
    if(active)tokens.push(token);done=true;
   }else if(c===' '||c==='\t'||c==='\r'){
    if(active){tokens.push(token);token='';active=false;}
   }else{token+=c;active=true;}
  }
  if(quote)bad();if(!done&&active)tokens.push(token);
  if(tokens.length)statements.push({start,end:i,tokens});
 }
 const sections=[];let current;
 for(const statement of statements){
  const [command,...args]=statement.tokens;
  if(command==='package'){if(args.length!==1||args[0]!=='dhcp'||current)bad();continue;}
  if(command==='config'){
   if(args.length<1||args.length>2||!ident(args[0])||args[1]!==undefined&&!ident(args[1]))bad();
   current={type:args[0],sectionName:args[1]??null,fields:[],statements:[statement]};sections.push(current);
  }else if(command==='option'||command==='list'){
   if(!current||args.length!==2||!ident(args[0]))bad();
   const old=current.fields.filter(f=>f.name===args[0]);
   if(old.length&&(command!=='list'||old.some(f=>f.kind!=='list')))bad();
   current.fields.push({kind:command,name:args[0],value:args[1]});current.statements.push(statement);
  }else bad();
 }
 const named=sections.filter(s=>s.sectionName).map(s=>s.sectionName);if(new Set(named).size!==named.length)bad();
 return sections;
}
const values=(record,name)=>record.fields.filter(f=>f.name===name).flatMap(f=>f.value.split(/\s+/).filter(Boolean));
const tags=record=>['tag','match_tag','networkid'].flatMap(name=>values(record,name));
function validateRecord(record,type){
 keys(record,['sectionName','fields'],'invalid_openwrt_configuration');
 if(record.sectionName!==null&&!ident(record.sectionName)||!Array.isArray(record.fields)||record.fields.length>256)bad();
 const seen=new Map();
 for(const field of record.fields){
  keys(field,['kind','name','value'],'invalid_openwrt_configuration');
  if(!['option','list'].includes(field.kind)||!allowed[type].has(field.name)||typeof field.value!=='string'||!field.value.isWellFormed()||/[\x00-\x1f\x7f]/.test(field.value)||Buffer.byteLength(field.value)>4096)bad();
  if(seen.has(field.name)&&(seen.get(field.name)!=='list'||field.kind!=='list'))bad();seen.set(field.name,field.kind);
 }
 for(const name of values(record,'name'))if(!domain(name))bad();
 for(const ip of values(record,'ip'))if(!isIP(ip)&&!(type==='host'&&ip==='ignore'))bad();
 for(const mac of values(record,'mac'))if(!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac))bad();
 for(const tag of tags(record))if(!/^[A-Za-z0-9_-]{1,100}$/.test(tag))bad();
 for(const instance of values(record,'instance'))if(!ident(instance))bad();
 if(type==='domain'&&(values(record,'name').length!==1||!values(record,'ip').length))bad();
 if(type==='host'&&!['name','ip','hostid'].some(name=>values(record,name).length))bad();
 return record;
}
function dependencyProjection(sections,kind,name){
 if(kind==='instance'){
  const matches=sections.filter(s=>s.type==='dnsmasq'&&s.sectionName===name);
  if(matches.length!==1)fail('openwrt_dependency_mismatch',409);
  return {name,fields:matches[0].fields};
 }
 const rules=sections.filter(s=>s.type==='tag'&&s.sectionName===name).map(s=>s.fields);
 for(const section of sections.filter(s=>s.type==='dnsmasq')){
  const fields=section.fields.filter(f=>['dhcp_option','dhcp_option_force'].includes(f.name)&&f.value.split(',').some(token=>token==='tag:'+name||token==='net:'+name));
  if(fields.length)rules.push({instance:section.sectionName,fields:section.fields});
 }
 if(!rules.length)fail('openwrt_dependency_mismatch',409);
 return {rules,instances:sections.filter(s=>s.type==='dnsmasq').map(({sectionName,fields})=>({sectionName,fields}))};
}
function dependencies(sections,records){
 const out=[];const refs=new Set();
 for(const record of records)for(const [kind,names]of [['tag',tags(record)],['instance',values(record,'instance')]]){
  for(const name of names)if(!refs.has(kind+':'+name)){refs.add(kind+':'+name);out.push({kind,name,value:dependencyProjection(sections,kind,name)});}
 }
 return out.sort((a,b)=>(a.kind+':'+a.name).localeCompare(b.kind+':'+b.name));
}
function validate(data,type){
 keys(data,['format','version','category','capturedAt','origin','records','dependencies'],'invalid_openwrt_configuration');
 if(data.format!=='duplicity-backup.openwrt-static'||data.version!==1||data.category!==categoryFor(type)||!Array.isArray(data.records)||data.records.length>10000||!Array.isArray(data.dependencies)||data.dependencies.length>20000)bad();
 if(data.capturedAt!==undefined&&(typeof data.capturedAt!=='string'||!Number.isFinite(Date.parse(data.capturedAt))))bad();
 if(data.origin!==undefined){keys(data.origin,['release','board','architecture'],'invalid_openwrt_configuration');for(const v of Object.values(data.origin))if(typeof v!=='string'||v.length>256||/[\x00-\x1f\x7f]/.test(v))bad();}
 const sectionType=data.category==='dhcp-host'?'host':'domain';
 data.records.forEach(r=>validateRecord(r,sectionType));
 const names=new Set(),macs=new Set(),domains=new Set();
 for(const record of data.records){
  if(record.sectionName){if(names.has(record.sectionName))bad();names.add(record.sectionName);}
  for(const mac of values(record,'mac')){if(macs.has(mac.toLowerCase()))bad();macs.add(mac.toLowerCase());}
  if(sectionType==='domain')for(const name of values(record,'name')){
   const mapping=name.toLowerCase()+':'+values(record,'ip').join(' ');if(domains.has(mapping))bad();domains.add(mapping);
  }
 }
 const refs=new Set();
 for(const record of data.records){for(const name of tags(record))refs.add('tag:'+name);for(const name of values(record,'instance'))refs.add('instance:'+name);}
 for(const dep of data.dependencies){keys(dep,['kind','name','value'],'invalid_openwrt_configuration');const key=dep.kind+':'+dep.name;if(!['tag','instance'].includes(dep.kind)||!refs.delete(key))bad();if(Buffer.byteLength(JSON.stringify(dep.value))>OPENWRT_LIMIT)bad();}
 if(refs.size)bad();
 return data;
}
export function parseOpenWrtPackage(bytes,type){
 if(!Buffer.isBuffer(bytes))bytes=Buffer.from(bytes);if(bytes.length>OPENWRT_LIMIT)fail('size_limit',413);
 let data;try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{bad();}
 // Our canonical package format rejects duplicate keys, alternate encodings and
 // appended bytes, just like the application's existing JSON archive format.
 if(!bytes.equals(Buffer.from(JSON.stringify(data))))bad();
 return validate(data,type);
}
export function captureConfiguration(text,type,metadata={}){
 const sections=parseUci(text),category=categoryFor(type),sectionType=category==='dhcp-host'?'host':'domain';
 const records=sections.filter(s=>s.type===sectionType).map(({sectionName,fields})=>({sectionName,fields}));
 const data={format:'duplicity-backup.openwrt-static',version:1,category,...metadata,records,dependencies:dependencies(sections,records)};
 validate(data,type);bounded(JSON.stringify(data));return data;
}
function quote(value){return "'"+value.replaceAll("'","'\\''")+"'";}
export function replaceConfiguration(text,data){
 const type=data.category==='dhcp-host'?'openwrt-dhcp-static':'openwrt-dns-static';validate(data,type);
 const sections=parseUci(text),target=data.category==='dhcp-host'?'host':'domain';
 const wanted=dependencies(sections,data.records);if(!equal(wanted,data.dependencies))fail('openwrt_dependency_mismatch',409);
 const selected=sections.filter(s=>s.type===target),ranges=selected.flatMap(s=>s.statements).sort((a,b)=>a.start-b.start);
 let remaining='',end=0;for(const range of ranges){remaining+=text.slice(end,range.start);end=range.end;}remaining+=text.slice(end);
 const names=new Set(sections.filter(s=>s.type!==target&&s.sectionName).map(s=>s.sectionName));let serial=0;
 let added='';
 for(const record of data.records){
  let name=record.sectionName;
  if(name&&names.has(name)){do{name='db_openwrt_'+(++serial);}while(names.has(name));}
  if(name)names.add(name);
  added+='config '+target+(name?' '+quote(name):'')+'\n';
  for(const field of record.fields)added+='\t'+field.kind+' '+field.name+' '+quote(field.value)+'\n';
  added+='\n';
 }
 const result=remaining+(remaining&&!remaining.endsWith('\n')?'\n':'')+added;bounded(result);parseUci(result);
 return {text:result,previousCount:selected.length};
}
