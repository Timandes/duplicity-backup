import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {healthcheckUrl,checkHealth} from './healthcheck.mjs';
test('health checks follow explicit bindings and use loopback for wildcard bindings',()=>{
 assert.equal(healthcheckUrl({}),'http://127.0.0.1:4173/healthz');
 assert.equal(healthcheckUrl({DB_LISTEN_HOST:'0.0.0.0',DB_PORT:'4174'}),'http://127.0.0.1:4174/healthz');
 assert.equal(healthcheckUrl({DB_LISTEN_HOST:'192.168.1.8',DB_PORT:'4174'}),'http://192.168.1.8:4174/healthz');
 assert.equal(healthcheckUrl({DB_LISTEN_HOST:'::'}),'http://[::1]:4173/healthz');
});
test('healthcheck reads readiness from a service bound to its explicit interface',async t=>{
 let ready=true;const server=http.createServer((_req,res)=>{res.writeHead(ready?200:503,{'Content-Type':'application/json'});res.end(JSON.stringify({ready}));});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const env={DB_LISTEN_HOST:'127.0.0.1',DB_PORT:String(server.address().port)};
 assert.equal(await checkHealth(env),true);ready=false;assert.equal(await checkHealth(env),false);
});
