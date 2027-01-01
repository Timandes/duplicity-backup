import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRemoteReferences,analyzeRcloneDependencies,selectRcloneClosure} from './backup-rclone-dependencies.mjs';
import {inspectRcloneSection,manualRemoteTypes} from './backup-rclone-schema.mjs';
import {parseRcloneFile,serializeRclone} from './backup-rclone-format.mjs';
import {parseRclone} from './backup-model.mjs';

test('parses ordered composite references with quoted unicode paths and flags',()=>{
 assert.deepEqual(parseRemoteReferences('union',{upstreams:'a:目录 "b:含 空格:ro" c::writeback'}),[
  {name:'a',path:'目录',field:'upstreams',flags:[]},
  {name:'b',path:'含 空格',field:'upstreams',flags:['ro']},
  {name:'c',path:'',field:'upstreams',flags:['writeback']},
 ]);
 assert.deepEqual(parseRemoteReferences('combine',{upstreams:'"资料=a:含 空格" archive=b:'}),[
  {name:'a',path:'含 空格',field:'upstreams',flags:[],mount:'资料'},
  {name:'b',path:'',field:'upstreams',flags:[],mount:'archive'},
 ]);
 assert.deepEqual(parseRemoteReferences('alias',{remote:'a:space "literal"'}),[{name:'a',path:'space "literal"',field:'remote',flags:[]}]);
 assert.deepEqual(parseRemoteReferences('smb',{}),[]);
});
test('rejects unsafe references and invalid mappings without exposing input',()=>{
 for(const remote of ['/tmp/local',':s3:bucket','a,pass=SECRET:path','${RCLONE_REMOTE}:path','a:path\u0001'])
  assert.throws(()=>parseRemoteReferences('crypt',{remote}),e=>e.code==='invalid_rclone_reference'&&!e.message.includes('SECRET'));
 for(const upstreams of ['"a:unclosed','a=base: a=other:','. =base:','.=base:','..=base:','a/b=base:','=base:'])
  assert.throws(()=>parseRemoteReferences('combine',{upstreams}),{code:'invalid_rclone_reference'});
});
test('propagates readiness through shared and cyclic chains',()=>{
 const sections=parseRcloneFile('[a]\ntype=smb\nhost=nas\n[b]\ntype=crypt\nremote=a:archive\n[c]\ntype=union\nupstreams=a: b:\n[d]\ntype=combine\nupstreams=pool=c: direct=a:\n[isolate]\ntype=s3\n');
 let graph=analyzeRcloneDependencies(sections);
 assert.equal(graph.get('d').ready,false);assert.deepEqual(graph.get('a').dependents,['b','c','d']);
 sections.get('b').password='OBSCURED';graph=analyzeRcloneDependencies(sections);
 assert.equal(graph.get('d').ready,true);assert.deepEqual([...selectRcloneClosure(sections,'d').keys()],['a','b','c','d']);
 assert.equal(JSON.stringify([...graph.values()]).includes('OBSCURED'),false);
 for(const config of ['[a]\ntype=alias\nremote=a:','[a]\ntype=alias\nremote=b:\n[b]\ntype=alias\nremote=c:\n[c]\ntype=alias\nremote=a:']){
  const bad=parseRcloneFile(config);assert.equal(analyzeRcloneDependencies(bad).get('a').ready,false);
  assert.throws(()=>selectRcloneClosure(bad,'a'),{code:'rclone_dependency_cycle'});
 }
 const missing=parseRcloneFile('[a]\ntype=alias\nremote=absent:');
 assert.deepEqual(analyzeRcloneDependencies(missing).get('a').missing,['absent']);
 assert.throws(()=>selectRcloneClosure(missing,'a'),{code:'rclone_dependency_missing'});
});
test('traverses long bounded chains without recursive stack growth',()=>{
 const sections=new Map([['leaf',{type:'s3'}]]);let previous='leaf';
 for(let i=0;i<1000;i++){const name='n'+i;sections.set(name,{type:'alias',remote:previous+':'});previous=name;}
 assert.equal(selectRcloneClosure(sections,previous).size,1001);
});
test('keeps primitive compatibility and validates composite fields',()=>{
 assert.deepEqual(manualRemoteTypes,['smb','s3','sftp','webdav']);
 for(const [type,fields] of [['s3',{}],['smb',{host:'nas'}],['webdav',{url:'https://nas.test'}],['sftp',{host:'nas',known_hosts:'nas ssh-ed25519 AAAA'}]])
  assert.equal(inspectRcloneSection('valid',{type,...fields}).ready,true);
 const crypt={type:'crypt',remote:'base:',password:'encoded',password2:'salt',filename_encryption:'standard',directory_name_encryption:'true',filename_encoding:'base32768',suffix:'.bin',strict_names:'false'};
 assert.equal(inspectRcloneSection('vault',crypt).ready,true);
 for(const [key,value] of Object.entries({filename_encryption:'bad',directory_name_encryption:'yes',filename_encoding:'hex',strict_names:'yes',unknown:'x',pass_bad_blocks:'true',no_data_encryption:'true',show_mapping:'true',server_side_across_configs:'true'}))
  assert.equal(inspectRcloneSection('vault',{...crypt,[key]:value}).importable,false,key);
 for(const key of ['pass_bad_blocks','no_data_encryption','show_mapping','server_side_across_configs'])assert.equal(inspectRcloneSection('vault',{...crypt,[key]:'false'}).ready,true);
 assert.equal(inspectRcloneSection('pool',{type:'union',upstreams:'base:',min_free_space:'1Gi'}).importable,true);
 for(const [key,value] of [['cache_time','-1'],['cache_time','1.5'],['min_free_space','oops'],['create_policy','unknown']])
  assert.equal(inspectRcloneSection('pool',{type:'union',upstreams:'base:',[key]:value}).importable,false);
 const sections=parseRcloneFile('[base]\ntype=s3\n[vault]\ntype=crypt\nremote=base:bucket\npassword=encoded');
 assert.equal(parseRclone(serializeRclone(sections),'vault').remotes.length,2);
 sections.get('vault').password='';assert.throws(()=>parseRclone(serializeRclone(sections),'vault'));
 assert.equal(parseRclone(serializeRclone(sections),'vault',{allowIncomplete:true}).sections.size,2);
});
test('rejects inherited object names as backend types',()=>{
 for(const type of ['constructor','toString','__proto__'])assert.equal(inspectRcloneSection('safe',{type}).importable,false);
});
test('union enforces two upstreams and only one writeback destination',()=>{
 for(const upstreams of ['a:', 'a::writeback b::writeback'])assert.throws(()=>parseRemoteReferences('union',{upstreams}),{code:'invalid_rclone_reference'});
 assert.deepEqual(parseRemoteReferences('union',{upstreams:'"a:quote""dir:nc" b:'})[0],{name:'a',path:'quote"dir',field:'upstreams',flags:['nc']});
});
test('required composite references cannot be absent blank or whitespace',()=>{
 for(const type of ['alias','crypt','union','combine'])for(const value of [undefined,'','   '])assert.throws(()=>parseRemoteReferences(type,{[type==='alias'||type==='crypt'?'remote':'upstreams']:value}),{code:'invalid_rclone_reference'});
});
test('cycles with repeated references and missing nodes stay bounded and report a cycle',()=>{
 const sections=new Map([['a',{type:'union',upstreams:'missing: '+'a: '.repeat(19)}]]);
 assert.throws(()=>selectRcloneClosure(sections,'a'),{code:'rclone_dependency_cycle'});
 assert.deepEqual(analyzeRcloneDependencies(sections).get('a').missing,['missing']);
});
