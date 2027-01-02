import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('./backup-openwrt-model.mjs').catch(()=>({}));
const connection={host:'router.example',auth:'password',password:'secret',knownHosts:'router.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'};
test('SSH authentication and host identity are required while root and port default',()=>{
 assert.equal(typeof api.parseConnection,'function');
 const value=api.parseConnection(connection);
 assert.equal(value.port,22);assert.equal(value.username,'root');
 for(const patch of [{host:''},{username:'admin'},{port:0},{password:''},{knownHosts:''},{host:'-option'},{auth:'agent'}])assert.throws(()=>api.parseConnection({...connection,...patch}));
});
test('private keys accept multiline data and public connections omit every credential',()=>{
 assert.equal(typeof api.parseConnection,'function');
 const value=api.parseConnection({...connection,auth:'private-key',password:undefined,privateKey:'-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',passphrase:'phrase'});
 assert.equal(value.privateKey.includes('\n'),true);
 const safe=api.publicConnection(value);assert.equal(safe.credentialConfigured,true);
 for(const key of ['privateKey','password','passphrase','knownHosts'])assert.equal(Object.hasOwn(safe,key),false);
 assert.equal(api.parseConnection({host:connection.host,auth:'private-key'},value).privateKey,value.privateKey);
 assert.throws(()=>api.parseConnection({host:'other.example',auth:'private-key'},value));
});
test('changing login method on the same device retains its verified host key',()=>{
 const previous=api.parseConnection(connection);
 const changed=api.parseConnection({host:connection.host,auth:'private-key',privateKey:'-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----'},previous);
 assert.equal(changed.knownHosts,previous.knownHosts);assert.equal(changed.password,undefined);
});
