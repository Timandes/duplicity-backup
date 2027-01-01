/** Synthetic loopback browser acceptance; never uses real user remotes. */
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';import http from 'node:http';import https from 'node:https';import {execFileSync} from 'node:child_process';
import {createStore} from '../backup-store.mjs';import {createWorkflow} from '../backup-workflow.mjs';import {createGatewayApp,PREFIX} from '../backup-gateway.mjs';import {chromium} from './browser-tools/node_modules/playwright/index.mjs';
const root=await fs.mkdtemp(join(os.tmpdir(),'db-rclone-connect-ui-')),secure=process.argv.includes('--https');let browser,server,flow,canceled=0,rootDenied=false;
const calls=[],errors=[];
try{
 const store=createStore({stateDir:join(root,'state')}),engine={status:async()=>({duplicity:{state:'missing'},rclone:{state:'ready',version:'fixture'}}),stop:async()=>{},testRclone:async({remote,path,config,signal})=>{
  calls.push({remote,path});
  if(remote.startsWith('composite_')){assert.match(config,/\[cloud\]/);assert.ok(config.includes('['+remote+']'));assert.doesNotMatch(config,/\[second\]|\[incomplete\]/);}
  if(path==='wait')await new Promise(resolve=>signal.addEventListener('abort',()=>{canceled++;resolve();},{once:true}));
  if(path==='denied'||!path&&rootDenied)throw Object.assign(new Error(),{code:'cli_permission_denied'});
 }};
 flow=createWorkflow({store,engine,shares:{list:async()=>[]},personalImport:false,tempDir:join(root,'tmp')});await flow.importRclone(1000,{config:'[cloud]\ntype=s3\nsecret_access_key=PRIVATE\n[second]\ntype=smb\nhost=nas.example\n[incomplete]\ntype=sftp\nhost=nas.example\n',names:['cloud','second','incomplete'],expectedRevision:(await flow.rcloneRemotes()).revision});
 const app=createGatewayApp({workflow:flow}),handler=(req,res)=>{for(const [key,value] of Object.entries({'x-trim-userid':'1000','x-trim-isadmin':'true'})){req.headers[key]=value;req.headersDistinct[key]=[value];}app(req,res);};
 if(secure){execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-keyout',join(root,'key.pem'),'-out',join(root,'cert.pem')],{stdio:'ignore'});server=https.createServer({key:await fs.readFile(join(root,'key.pem')),cert:await fs.readFile(join(root,'cert.pem'))},handler);}else server=http.createServer(handler);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:1050}});page.setDefaultTimeout(4000);page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${secure?'https':'http'}://127.0.0.1:${server.address().port}${PREFIX}/`);await page.getByRole('button',{name:'备份目标',exact:true}).click();
 const workspace=page.getByRole('region',{name:'rclone 配置管理'}),panel=page.getByRole('complementary');
 const open=async()=>{await workspace.getByRole('button',{name:'测试连接',exact:true}).click();await page.getByLabel('测试路径',{exact:true}).waitFor();};
 const start=()=>page.getByRole('button',{name:'开始测试',exact:true}).click();const success=async()=>{try{await page.getByRole('heading',{name:'连接测试通过（可读取目录）',exact:true}).waitFor();}catch(e){console.error(page.url(),await page.locator('body').innerText(),{errors,calls});throw e;}};const close=async()=>{await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();await panel.waitFor({state:'detached'});};
 // The missing standalone button is the intended initial RED assertion.
 await open();assert.equal(await page.getByLabel('测试路径',{exact:true}).inputValue(),'');assert.deepEqual(await store.listTargets(),[]);assert.deepEqual(await store.listTasks(),[]);
 await start();await success();assert.deepEqual(calls.at(-1),{remote:'cloud',path:''});await panel.getByRole('status').getByText('cloud:',{exact:true}).waitFor();assert.ok(await panel.locator('time').getAttribute('datetime'));assert.equal(await workspace.getByText('配置检查通过',{exact:true}).count(),2);
 await page.getByLabel('测试路径',{exact:true}).fill('bucket/照片');assert.equal(await page.getByRole('heading',{name:'连接测试通过（可读取目录）',exact:true}).count(),0);await start();await success();assert.deepEqual(calls.at(-1),{remote:'cloud',path:'bucket/照片'});
 await page.getByLabel('测试路径',{exact:true}).fill('denied');await start();await panel.getByRole('alert').filter({hasText:'没有列举该路径的权限'}).waitFor();assert.equal(await page.getByLabel('测试路径',{exact:true}).inputValue(),'denied');await page.getByLabel('测试路径',{exact:true}).fill('/');await start();await success();assert.equal(calls.at(-1).path,'');
 await page.getByLabel('测试路径',{exact:true}).fill('wait');await start();await panel.getByText('正在测试连接…',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'开始测试',exact:true}).isDisabled(),true);await close();await page.waitForFunction(()=>true);for(let i=0;i<100&&canceled<1;i++)await new Promise(r=>setTimeout(r,10));assert.equal(canceled,1);
 await open();assert.equal(await page.getByLabel('测试路径',{exact:true}).inputValue(),'');assert.equal(await panel.getByRole('heading',{name:'连接测试通过（可读取目录）',exact:true}).count(),0);
 rootDenied=true;await start();await panel.getByRole('alert').filter({hasText:'具体路径'}).waitFor();await page.getByLabel('测试路径',{exact:true}).fill('bucket/allowed');await start();await success();rootDenied=false;
 for(const width of [390,320]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.equal(await page.getByLabel('测试路径',{exact:true}).isVisible(),true);}
 await page.setViewportSize({width:1440,height:1050});await close();await workspace.getByRole('button',{name:'second',exact:true}).click();await open();await start();await success();assert.equal(calls.at(-1).remote,'second');await close();
 await workspace.getByRole('button',{name:'incomplete',exact:true}).click();assert.equal(await workspace.getByRole('button',{name:'测试连接',exact:true}).isDisabled(),true);await workspace.getByRole('button',{name:'cloud',exact:true}).click();
 // A changed configuration closes the stale panel, even if a request just finished.
 await open();const before=await flow.rcloneRemotes();await flow.saveRclone(1000,'cloud',{fields:{region:'changed'},expectedRevision:before.revision});await start();await panel.waitFor({state:'detached'});await page.getByText('rclone 配置已更新，请重新打开操作。',{exact:true}).waitFor();
 await open();await start();await success();await close();
 await flow.importRclone(1000,{config:'[composite_alias]\ntype=alias\nremote=cloud:bucket\n[composite_crypt]\ntype=crypt\nremote=composite_alias:\npassword=CRYPT-PRIVATE\n[composite_union]\ntype=union\nupstreams=composite_alias: composite_crypt:\n[composite_combine]\ntype=combine\nupstreams=pool=composite_union:\n',names:['composite_alias','composite_crypt','composite_union','composite_combine'],expectedRevision:(await flow.rcloneRemotes()).revision});
 await workspace.getByRole('button',{name:'刷新 Remote',exact:true}).click();
 for(const remote of ['composite_alias','composite_crypt','composite_union','composite_combine']){await workspace.getByRole('button',{name:remote,exact:true}).click();await open();assert.equal((await panel.innerText()).includes('undefined'),false);await page.getByLabel('测试路径',{exact:true}).fill(remote==='composite_combine'?'pool/backups':'backups');await start();await success();assert.equal(calls.at(-1).remote,remote);await close();}
 await workspace.getByRole('button',{name:'Remote 依赖图',exact:true}).click();const graph=page.getByRole('dialog',{name:'Remote 依赖图',exact:true});await graph.waitFor();await page.keyboard.press('Escape');await graph.waitFor({state:'detached'});
 await fs.mkdir('dist/validation',{recursive:true});await page.screenshot({path:`dist/validation/rclone-connection-${secure?'https':'http'}.png`,fullPage:true});
 assert.deepEqual(await store.listTargets(),[]);assert.deepEqual(await store.listTasks(),[]);assert.deepEqual(errors,[]);assert.equal((await page.content()).includes('PRIVATE'),false);
 console.log(`PASS ${secure?'HTTPS':'HTTP'}: standalone rclone tests, roots/paths, empty results, permission retry, stale config, cancellation, switching and narrow layouts`);
}finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await flow?.close();await fs.rm(root,{recursive:true,force:true});}
