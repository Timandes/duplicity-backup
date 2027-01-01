import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCipheriv,scryptSync} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {createStore} from './backup-store.mjs';
import {backupEntities,duplicity} from './test-fixtures/entities.mjs';

import {encodeConfigPackage,decodeConfigPackage} from './backup-config-package.mjs';
const password='test passphrase 口令';
const empty={schemaVersion:3,settings:{scheduledConcurrency:2},sources:[],processors:[],targets:[],tasks:[],generations:[],remoteConfigs:[],rcloneDefinitions:[]};

test('complete current store and historical credentials round trip privately with and without gzip',async t=>{
  const stateDir=await fs.mkdtemp(join(tmpdir(),'package-'));
  const store=createStore({stateDir});
  t.after(async()=>{await store.close();await fs.rm(stateDir,{recursive:true,force:true});});
  const {processor}=await backupEntities(store,{processor:duplicity({encryption:{enabled:true,credential:'HISTORICAL'}})});
  await store.updateProcessor(processor.id,{...duplicity({encryption:{enabled:true,credential:'CURRENT'}}),expectedRevision:1});
  const snapshot=await store.exportPrivate();
  snapshot.rcloneDefinitions.push({id:'draft',config:'[draft]\ntype = sftp\nhost = example.org\npass = SENSITIVE\n'});
  assert.equal(snapshot.generations.length,2);
  for(const compression of ['none','gzip']){
    const encoded=await encodeConfigPackage(snapshot,password,{compression});
    assert.doesNotMatch(encoded.toString(),/HISTORICAL|CURRENT|photos|example.org|SENSITIVE|passphrase/);
    assert.deepEqual(await decodeConfigPackage(encoded,password),snapshot);
    const again=await encodeConfigPackage(snapshot,password,{compression});
    const header=buf=>JSON.parse(buf.subarray(9,9+buf.readUInt32BE(5)));
    assert.notEqual(header(encoded).salt,header(again).salt);
    assert.notEqual(header(encoded).nonce,header(again).nonce);
    assert.deepEqual(Object.keys(header(encoded)).sort(),['compression','content','nonce','salt']);
  }
  snapshot.generations[0].processorSnapshot.ext.executable='unexpected';
  await assert.rejects(encodeConfigPackage(snapshot,password),{code:'invalid_snapshot'});
});

test('wrong password, header and body edits, truncation and trailing bytes fail without disclosing details',async()=>{
  const data=await encodeConfigPackage(empty,password,{compression:'none'});
  const bad=error=>error.code==='invalid_package'&&error.message===error.code&&!error.cause;
  await assert.rejects(decodeConfigPackage(data,'WRONG'),bad);
  for(const i of [0,4,8,9+data.readUInt32BE(5),data.length-1]){
    const copy=Buffer.from(data);copy[i]^=1;
    await assert.rejects(decodeConfigPackage(copy,password),bad);
  }
  const header=Buffer.from(data);
  header.write('gzip',header.indexOf('none'));
  await assert.rejects(decodeConfigPackage(header,password),bad);
  for(const candidate of [data.subarray(0,7),data.subarray(0,-1),Buffer.concat([data,Buffer.from([0])])]){
    await assert.rejects(decodeConfigPackage(candidate,password),bad);
  }
});

test('input bounds reject oversized envelope, header, UTF-8 password and unsupported compression',async()=>{
  const data=await encodeConfigPackage(empty,password);
  for(const key of ['','界'.repeat(1366)]){
    await assert.rejects(encodeConfigPackage(empty,key),{code:'credential_missing'});
    await assert.rejects(decodeConfigPackage(data,key),{code:'credential_missing'});
  }
  await assert.rejects(encodeConfigPackage(empty,password,{compression:'custom'}),{code:'invalid_package'});
  await assert.rejects(decodeConfigPackage(Buffer.alloc(66*1024*1024),password),{code:'size_limit'});
  data.writeUInt32BE(4097,5);
  await assert.rejects(decodeConfigPackage(data,password),{code:'size_limit'});
});

// Independent v1 encoder for authenticated but malformed inputs. This ensures
// format rejection isn't merely a side effect of the authentication failing.
function fixture(){
  const salt=Buffer.alloc(16,1),nonce=Buffer.alloc(12,2);
  const header={content:'configuration',compression:'none',salt:salt.toString('base64'),nonce:nonce.toString('base64')};
  const key=scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  return (body,edit=text=>text)=>{
    const json=Buffer.from(edit(JSON.stringify(header)));
    const prefix=Buffer.alloc(9);prefix.write('DBPK');prefix[4]=1;prefix.writeUInt32BE(json.length,5);
    const aad=Buffer.concat([prefix,json]);
    const cipher=createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(aad);
    return Buffer.concat([aad,cipher.update(body),cipher.final(),cipher.getAuthTag()]);
  };
}

test('registered format is strict even when an unknown or duplicate field is authenticated',async()=>{
  const make=fixture(),valid=JSON.stringify({version:1,configuration:empty});
  assert.deepEqual(await decodeConfigPackage(make(valid),password),empty);
  for(const edit of [
    s=>s.replace('{','{"N":32768,'),s=>s.replace('{','{"compression":"none",'),
    s=>s.replace('none','unsupported'),s=>s.replace('==',''),s=>s.replace('configuration','files')
  ])await assert.rejects(decodeConfigPackage(make(valid,edit),password),{code:'invalid_package'});
  for(const text of [valid+'\n',valid.replace('{','{"version":1,'),valid.replace('schemaVersion":3','schemaVersion":2'),
    valid.replace('processors":[]','processors":[{"type":"exec","command":"SECRET"}]'),'{"SECRET":']){
    await assert.rejects(decodeConfigPackage(make(text),password),e=>e.code==='invalid_package'&&!e.cause&&!e.message.includes('SECRET'));
  }
});

test('decompression is authenticated first and capped at 64 MiB even for a highly compressible payload',async()=>{
  const make=fixture(),packed=make(gzipSync(Buffer.alloc(64*1024*1024+1)),s=>s.replace('none','gzip'));
  await assert.rejects(decodeConfigPackage(packed,password),{code:'size_limit'});
  packed[packed.length-1]^=1;
  await assert.rejects(decodeConfigPackage(packed,password),{code:'invalid_package'});
});

test('package passwords must have a unique well-formed UTF-8 representation',async()=>{
  await assert.rejects(encodeConfigPackage(empty,'bad\ud800'),{code:'credential_missing'});
});

test('authenticated snapshots refuse malformed Unicode in current and historical paths and credentials',async t=>{
  const stateDir=await fs.mkdtemp(join(tmpdir(),'unicode-package-'));
  const store=createStore({stateDir});
  t.after(async()=>{await store.close();await fs.rm(stateDir,{recursive:true,force:true});});
  const {task,processor}=await backupEntities(store,{processor:duplicity({encryption:{enabled:true,credential:'old'}})});
  await store.updateProcessor(processor.id,{...duplicity({encryption:{enabled:true,credential:'new'}}),expectedRevision:1});
  const original=await store.exportPrivate(),make=fixture();
  for(const age of ['current','historical'])for(const field of ['path','credential']){
    await t.test(age+' '+field,async()=>{
      const snapshot=structuredClone(original);
      const generation=snapshot.generations.find(g=>(g.id===task.generationId)===(age==='historical'));
      const source=generation.sourcesSnapshot[0].source,processor=generation.processorSnapshot;
      if(field==='path')source.ext.path='photos/\ud800';
      else processor.ext.encryption.credential='bad\ud800';
      if(age==='current'){
        snapshot.sources[0].ext.path=source.ext.path;
        snapshot.processors[0].ext.encryption.credential=processor.ext.encryption.credential;
      }
      const bytes=make(JSON.stringify({version:1,configuration:snapshot}));
      await assert.rejects(decodeConfigPackage(bytes,password),{code:'invalid_package'});
      await assert.rejects(encodeConfigPackage(snapshot,password),{code:'invalid_snapshot'});
    });
  }
});

test('authenticated packages require one complete live Remote catalog, independent of the ready cache',async()=>{
 const make=fixture(),draft={id:'draft',config:'[draft]\ntype = sftp\nhost = host\n'};
 const decode=configuration=>decodeConfigPackage(make(JSON.stringify({version:1,configuration})),password);
 const ready={id:'cloud',config:'[cloud]\ntype = s3\nsecret_access_key = ACCESS\n'};
 const good={...empty,remoteConfigs:[ready],rcloneDefinitions:[ready,draft]};
 assert.deepEqual(await decode(good),good);
 for(const rcloneDefinitions of [undefined,[draft,draft],[{...draft,config:draft.config+'known_hosts_file=/unsafe'}],[{...ready,config:ready.config.replace('ACCESS','STALE')}]]){
  await assert.rejects(decode({...good,rcloneDefinitions}),{code:'invalid_package'});
 }
});
