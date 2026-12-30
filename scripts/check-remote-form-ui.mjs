import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createStore} from '../backup-store.mjs';
import {createWorkflow} from '../backup-workflow.mjs';
import {createRcloneSources} from '../backup-rclone-sources.mjs';
import {createGatewayApp,PREFIX} from '../backup-gateway.mjs';
import {checkRcloneUi} from './check-rclone-ui.mjs';
import {chromium} from './browser-tools/node_modules/playwright/index.mjs';

const root=await fs.mkdtemp(join(os.tmpdir(),'db-remote-form-')),secure=process.argv.includes('--https');let server,browser,workflow;
try{
 const share={id:'data',label:'数据',path:join(root,'share'),readable:true,writable:true};await fs.mkdir(share.path);
 const shares={list:async()=>[share],resolve:async()=>share,authorize:async()=>true};
 const engine={obscure:async value=>'TEST-OBSCURE-'+value,status:async()=>({duplicity:{state:'ready',version:'duplicity 3.2.2'},rclone:{state:'ready',version:'rclone fixture'}}),stop:async()=>{}};
 const personalConfig='[personal_fixture]\ntype=s3\nsecret_access_key=PERSONAL-BROWSER-SECRET\n';
 const rcloneSources=createRcloneSources({shares,personal:{discover:async()=>({sources:[{id:'standard',path:'/home/synthetic-user-with-a-long-account-name/.config/rclone/rclone.conf',state:'ready'}]}),read:async()=>personalConfig},readNas:async(base,path,authorize)=>{await authorize(join(base,path),'read');return fs.readFile(join(base,path),'utf8');}});
 workflow=createWorkflow({store:createStore({stateDir:join(root,'state')}),shares,engine,rcloneSources,tempDir:join(root,'tmp')});
 const app=createGatewayApp({workflow});
 const handler=(req,res)=>{for(const [key,value] of Object.entries({'x-trim-userid':'1000','x-trim-isadmin':'true',host:new URL('http://'+req.headers.host).hostname})){req.headers[key]=value;req.headersDistinct[key]=[value];}app(req,res);};
 if(secure){execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(root,'key'),'-out',join(root,'cert'),'-subj','/CN=localhost','-days','1'],{stdio:'ignore'});server=https.createServer({key:await fs.readFile(join(root,'key')),cert:await fs.readFile(join(root,'cert'))},handler);}else server=http.createServer(handler);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 browser=await chromium.launch({headless:true});const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:1050}}),errors=[];page.setDefaultTimeout(7000);page.on('pageerror',error=>errors.push(error.message));
 await page.goto(`${secure?'https':'http'}://127.0.0.1:${server.address().port}${PREFIX}/`);await checkRcloneUi({page,workflow,root});assert.deepEqual(errors,[]);
 console.log(`PASS ${secure?'HTTPS':'HTTP'} Remote UI: real config persistence, imports, creation, editing, deletion and grouped form behavior`);
}finally{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));await workflow?.close();await fs.rm(root,{recursive:true,force:true});}
