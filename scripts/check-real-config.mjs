/** Isolated Linux acceptance with a real worker, no external service or personal data. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verifyTakeover} from '../test-fixtures/config-takeover.mjs';
import {local} from '../test-fixtures/entities.mjs';

assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const load=name=>import(pathToFileURL(join(moduleRoot,'backup-'+name+'.mjs')));
const {createStore}=await load('store'),{createWorkflow}=await load('workflow');
const {createEngine}=await load('engine'),{decodeConfigPackage}=await load('config-package');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-real-takeover-')),uid=process.getuid();
const grant={id:'shared',label:'fixture',path:join(root,'shared'),readable:true,writable:true};
const shares={list:async()=>[grant],resolve:async(user,id)=>{
 assert.equal(user,uid);assert.equal(id,grant.id);return grant;
},authorize:async(user,path)=>user===uid&&(path===grant.path||path.startsWith(grant.path+'/'))};
function install(name){
 const engine=createEngine({cliPath:process.env.DB_CLI,workDir:join(root,name+'-engine'),rclonePaths:[]});
 const store=createStore({stateDir:join(root,name+'-state')});
 return createWorkflow({engine,store,shares,tempDir:join(root,name+'-temp')});
}
try{
 await fs.mkdir(grant.path);
 const evidence=await verifyTakeover({install,decodeConfigPackage,uid,grant,target:local('archive',grant.id)});
 console.log(JSON.stringify(evidence,null,2));
 console.log('PASS two encrypted generations, authenticated configuration takeover, fresh-cache incremental and all five restores');
}finally{await fs.rm(root,{recursive:true,force:true});}
