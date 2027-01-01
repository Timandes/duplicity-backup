import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import http from 'node:http';
import https from 'node:https';
import {execFileSync} from 'node:child_process';
import {checkRcloneUi,checkCompositeImports} from './check-rclone-ui.mjs';
import {checkRcloneCompositionUi} from './check-rclone-composition-ui.mjs';
import {checkRcloneImportEdges} from './check-rclone-import-edges.mjs';

const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const {createStore}=await import(pathToFileURL(join(moduleRoot,'backup-store.mjs')));
const {createWorkflow}=await import(pathToFileURL(join(moduleRoot,'backup-workflow.mjs')));
const {createRcloneSources}=await import(pathToFileURL(join(moduleRoot,'backup-rclone-sources.mjs')));
const {createGatewayApp,PREFIX}=await import(pathToFileURL(join(moduleRoot,'backup-gateway.mjs')));
const {chromium}=await import(process.env.DB_PLAYWRIGHT_MODULE?pathToFileURL(join(process.env.DB_PLAYWRIGHT_MODULE,'index.mjs')).href:'./browser-tools/node_modules/playwright/index.mjs');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-rclone-imports-')),secure=process.argv.includes('--https');let server,browser,workflow;
try{
 const share=join(root,'share');await fs.mkdir(share);
 const shares={list:async()=>[{id:'data',label:'数据',path:share,readable:true,writable:true}],resolve:async()=>({id:'data',label:'数据',path:share,readable:true,writable:true}),authorize:async()=>true};
 await fs.writeFile(join(root,'personal.conf'),'[personal_fixture]\ntype=s3\nsecret_access_key=PERSONAL-BROWSER-SECRET\n');
 const rcloneSources=createRcloneSources({shares,personal:{discover:async uid=>{assert.equal(uid,1000);return {sources:[{id:'standard',path:'/home/synthetic-user-with-a-long-account-name/.config/rclone/rclone.conf',state:'ready'},{id:'legacy',path:'/home/synthetic/.rclone.conf',state:'missing'}]};},read:async()=>fs.readFile(join(root,'personal.conf'),'utf8')},readNas:async(base,path,authorize)=>{await authorize(join(base,path),'read');return fs.readFile(join(base,path),'utf8');}});
 const engine={obscure:async value=>'TEST-OBSCURE-'+value,status:async()=>({duplicity:{state:'ready',version:'duplicity 3.2.2'},rclone:{state:'ready',version:'synthetic'}}),stop:async()=>{}};
 workflow=createWorkflow({store:createStore({stateDir:join(root,'state')}),shares,engine,rcloneSources,tempDir:join(root,'temp')});
 const app=createGatewayApp({workflow}),handler=(req,res)=>{for(const [key,value] of Object.entries({'x-trim-userid':'1000','x-trim-isadmin':'true',host:new URL('http://'+req.headers.host).hostname})){req.headers[key]=value;req.headersDistinct[key]=[value];}app(req,res);};
 if(secure){execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(root,'key'),'-out',join(root,'cert'),'-subj','/CN=localhost','-days','1'],{stdio:'ignore'});server=https.createServer({key:await fs.readFile(join(root,'key')),cert:await fs.readFile(join(root,'cert'))},handler);}else server=http.createServer(handler);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 browser=await chromium.launch({headless:true});const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:1050}}),errors=[];page.setDefaultTimeout(7000);page.on('pageerror',error=>errors.push(error.message));
 await page.goto(`${secure?'https':'http'}://127.0.0.1:${server.address().port}${PREFIX}/`);
 await checkCompositeImports({page,workflow,root});await checkRcloneCompositionUi({page,workflow,root});await checkRcloneImportEdges(page);await checkRcloneUi({page,workflow,root});assert.deepEqual(errors,[]);
 await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();await page.getByText('已找到个人配置',{exact:true}).waitFor();
 await fs.mkdir('dist/validation',{recursive:true});await page.screenshot({path:`dist/validation/rclone-import-${secure?'https':'http'}-desktop.png`,fullPage:true});
 await page.getByRole('tab',{name:'粘贴文本',exact:true}).click();await page.getByRole('button',{name:'插入 SMB 模板',exact:true}).click();await page.setViewportSize({width:390,height:1000});await page.screenshot({path:`dist/validation/rclone-import-${secure?'https':'http'}-mobile.png`,fullPage:true});
 console.log(`${secure?'HTTPS':'HTTP'} PASS: real rclone import endpoints with synthetic personal/NAS/upload/paste configuration and approved tab/template UI`);
}finally{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));await workflow?.close();await fs.rm(root,{recursive:true,force:true});}
