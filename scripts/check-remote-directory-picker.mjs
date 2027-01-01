import {backupTask} from '../test-fixtures/acceptance.mjs';
/** Real app/form/API integration, synthetic remote filesystem; no user connections. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import http from 'node:http';
import https from 'node:https';
import {execFileSync} from 'node:child_process';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const {createStore}=await import(pathToFileURL(join(moduleRoot,'backup-store.mjs')));
const {createWorkflow}=await import(pathToFileURL(join(moduleRoot,'backup-workflow.mjs')));
const {createGatewayApp,PREFIX}=await import(pathToFileURL(join(moduleRoot,'backup-gateway.mjs')));
const {parseRemoteDirectories}=await import(pathToFileURL(join(moduleRoot,'backup-rclone-browser.mjs')));
const {chromium}=await import(process.env.DB_PLAYWRIGHT_MODULE?pathToFileURL(process.env.DB_PLAYWRIGHT_MODULE+'/index.mjs').href:'./browser-tools/node_modules/playwright/index.mjs');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-picker-ui-')),secure=process.argv.includes('--https'),calls=[];let server,browser,changeConfig=true;
const trees={archive:{'':['photos','empty','denied','a:b'],'photos':['2026','originals'],'photos/2026':['家庭相册'],'photos/2026/家庭相册':[],'photos/originals':[],empty:[],conflict:[]},restricted:{'bucket/known':['photos'],'bucket/known/photos':[]}};
const fail=code=>{throw Object.assign(new Error(code),{code,status:502});};
const shares={list:async()=>[{id:'data',label:'数据',path:root,readable:true,writable:true}],resolve:async()=>({id:'data',label:'数据',path:root,readable:true,writable:true}),authorize:async()=>true};
const engine={status:async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}}),stop:async()=>{},browseRclone:async({remote,path})=>{
 calls.push({remote,path});if(path==='denied'||remote==='restricted'&&!path)fail('cli_permission_denied');
 if(path==='conflict'&&changeConfig){changeConfig=false;await workflow.saveRclone(1000,'archive',{fields:{host:'updated.example'},expectedRevision:(await workflow.rcloneRemotes()).revision});}
 const names=trees[remote]?.[path];if(!names)fail('remote_directory_missing');return parseRemoteDirectories(JSON.stringify(names.map(name=>({Name:name,Path:name,IsDir:true}))),path);
}};
const store=createStore({stateDir:join(root,'state')}),workflow=createWorkflow({store,engine,shares,tempDir:join(root,'tmp'),personalImport:false});
try{
 await workflow.importRclone(1000,{config:'[archive]\ntype=smb\nhost=fixture.example\npass=UI-SERVER-SECRET\n[restricted]\ntype=s3\n',names:['archive','restricted'],expectedRevision:(await workflow.rcloneRemotes()).revision});
 const app=createGatewayApp({workflow});const handler=(req,res)=>{for(const [key,value] of [['x-trim-userid','1000'],['x-trim-isadmin','true']]){req.headers[key]=value;req.headersDistinct[key]=[value];}app(req,res);};
 if(secure){execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-keyout',join(root,'key.pem'),'-out',join(root,'cert.pem')],{stdio:'ignore'});server=https.createServer({key:await fs.readFile(join(root,'key.pem')),cert:await fs.readFile(join(root,'cert.pem'))},handler);}else server=http.createServer(handler);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}}),errors=[];page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
 const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true}),picker=()=>page.getByRole('dialog',{name:'选择远端目录'}),enter=name=>button('进入 '+name,picker()).click();
 const browse=async()=>{await button('浏览…').click();await picker().waitFor();};const ready=()=>button('选择此目录',picker()).waitFor({state:'visible'});const choose=async()=>{await button('选择此目录',picker()).click();await picker().waitFor({state:'detached'});};
 await page.goto(`${secure?'https':'http'}://127.0.0.1:${server.address().port}${PREFIX}/`);await button('备份目标').click();await button('新建目标').click();await page.getByLabel('存储位置',{exact:true}).selectOption('rclone');
 assert.equal(await button('浏览…').isDisabled(),true);await page.getByLabel('Remote 名称',{exact:true}).selectOption('archive');await page.getByLabel('目标名称',{exact:true}).fill('目录选择测试');
 await browse();await enter('photos');await enter('2026');await button('进入 家庭相册',picker()).waitFor();assert.equal(await button('a:b',picker()).count(),0);await choose();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'photos/2026');
 await browse();await button('进入 家庭相册',picker()).waitFor();await button('返回上级',picker()).click();await button('取消',picker()).click();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'photos/2026');
 await browse();await page.keyboard.press('Escape');assert.equal(await picker().count(),0);assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'photos/2026');assert.equal(await button('浏览…').evaluate(el=>el===document.activeElement),true);assert.equal(await page.getByRole('heading',{name:'新建目标',exact:true}).count(),1);
 await page.getByLabel('远端路径',{exact:true}).fill('new/not-created');await browse();await picker().getByRole('alert').waitFor();assert.equal(await button('选择此目录',picker()).isDisabled(),true);await button('根目录',picker()).click();await button('进入 photos',picker()).waitFor();await choose();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'');
 await browse();await enter('empty');await picker().getByText('此目录下没有子目录',{exact:true}).waitFor();await choose();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'empty');
 await page.getByLabel('远端路径',{exact:true}).fill('');await browse();await button('a:b',picker()).waitFor();assert.equal(await button('a:b',picker()).isDisabled(),true);await enter('denied');await picker().getByRole('alert').waitFor();assert.equal(await button('选择此目录',picker()).isDisabled(),true);await button('刷新',picker()).click();await picker().getByRole('alert').waitFor();await button('取消',picker()).click();
 await page.getByLabel('远端路径',{exact:true}).fill('../bad');await browse();await picker().getByText('输入路径格式无效，已打开根目录。',{exact:true}).waitFor();await button('进入 photos',picker()).waitFor();await button('取消',picker()).click();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'../bad');
 await page.getByLabel('Remote 名称',{exact:true}).selectOption('restricted');await page.getByLabel('远端路径',{exact:true}).fill('bucket/known');const before=calls.length;await browse();await enter('photos');await choose();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'bucket/known/photos');assert.equal(calls.slice(before).some(call=>call.path===''),false);
 await page.getByLabel('Remote 名称',{exact:true}).selectOption('archive');await page.getByLabel('远端路径',{exact:true}).fill('conflict');await browse();await picker().getByRole('alert').waitFor();assert.equal(await button('选择此目录',picker()).isDisabled(),true);assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'conflict');await button('刷新',picker()).click();await picker().getByText('此目录下没有子目录',{exact:true}).waitFor();await button('取消',picker()).click();
 // A response from an abandoned navigation must never replace the current list.
 let delayed=Promise.withResolvers(),aborts=0;page.on('requestfailed',r=>{if(r.url().endsWith('/directories'))aborts++;});
 await page.route('**/api/rclone/remotes/*/directories',async route=>{const body=route.request().postDataJSON();if(body.path==='slow'){delayed.resolve();await new Promise(r=>setTimeout(r,450));await route.fulfill({contentType:'application/json',body:JSON.stringify({remote:'archive',path:'slow',revision:body.expectedRevision,directories:[{name:'STALE',path:'slow/STALE',selectable:true}]})}).catch(()=>{});}else await route.continue();});
 await page.getByLabel('远端路径',{exact:true}).fill('slow');await browse();await delayed.promise;await button('根目录',picker()).click();await button('进入 photos',picker()).waitFor();await page.waitForTimeout(550);assert.equal(await button('进入 STALE',picker()).count(),0);assert.ok(aborts>0,'navigation must abort the old fetch');await button('取消',picker()).click();await page.unroute('**/api/rclone/remotes/*/directories');
 await page.getByLabel('远端路径',{exact:true}).fill('');
 for(const width of [1440,1050,650,390,320]){
  await page.setViewportSize({width,height:900});await browse();await button('进入 photos',picker()).waitFor();await ready();await page.keyboard.press('Tab');assert.equal(await picker().evaluate(el=>el.contains(document.activeElement)),true);await page.keyboard.press('Shift+Tab');assert.equal(await picker().evaluate(el=>el.contains(document.activeElement)),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.equal(await picker().evaluate(el=>el.scrollWidth>el.clientWidth),false);
  if(width===1440||width===390){await fs.mkdir('dist/validation',{recursive:true});await page.screenshot({path:`dist/validation/directory-picker-${secure?'https':'http'}-${width}.png`,fullPage:true});}
  await page.keyboard.press('Escape');assert.equal(await picker().count(),0);assert.equal(await button('浏览…').evaluate(el=>el===document.activeElement),true);
 }
 await page.setViewportSize({width:1440,height:1000});
 if(!process.argv.includes('--review-missing')){
  await page.getByLabel('远端路径',{exact:true}).fill('photos');await browse();await enter('2026');await button('进入 家庭相册',picker()).waitFor();
  await workflow.saveRclone(1000,'archive',{fields:{host:'changed-after-list.example'},expectedRevision:(await workflow.rcloneRemotes()).revision});await button('选择此目录',picker()).click();await picker().getByRole('alert').waitFor();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'photos');assert.equal(await button('选择此目录',picker()).isDisabled(),true);await button('刷新',picker()).click();await button('进入 家庭相册',picker()).waitFor();await button('取消',picker()).click();
  // Confirmation metadata reads must also be cancelled when the dialog closes.
  await browse();await button('进入 2026',picker()).waitFor();const validation=Promise.withResolvers(),metadata=await workflow.rcloneRemotes();
  await page.route('**/api/rclone/remotes',async route=>{validation.resolve();await new Promise(r=>setTimeout(r,450));await route.fulfill({contentType:'application/json',body:JSON.stringify(metadata)}).catch(()=>{});});
  await button('选择此目录',picker()).click();await validation.promise;assert.equal(await button('选择此目录',picker()).isDisabled(),true);await page.keyboard.press('Escape');await browse();await button('进入 2026',picker()).waitFor();await page.waitForTimeout(550);assert.equal(await picker().count(),1);assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'photos');await button('取消',picker()).click();await page.unroute('**/api/rclone/remotes');
 }
 if(!process.argv.includes('--review-confirm')){
  await page.getByLabel('远端路径',{exact:true}).fill('photos');await browse();await button('进入 2026',picker()).waitFor();await workflow.deleteRclone(1000,'archive',{expectedRevision:(await workflow.rcloneRemotes()).revision});await button('刷新',picker()).click();await picker().getByRole('alert').waitFor();await button('取消',picker()).click();
  const remote=page.getByLabel('Remote 名称',{exact:true});assert.equal(await remote.evaluate(el=>el.selectedOptions[0]?.value),'archive','deleted Remote must remain visibly selected until explicitly changed');assert.equal(await button('保存目标').isDisabled(),true);assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'photos');await remote.selectOption('restricted');assert.equal(await button('保存目标').isDisabled(),false);
  await button('关闭操作面板').click();await button('放弃修改').click();await workflow.importRclone(1000,{config:'[archive]\ntype=smb\nhost=fixture.example\npass=UI-SERVER-SECRET',names:['archive'],expectedRevision:(await workflow.rcloneRemotes()).revision});await button('刷新 Remote').click();await page.getByText('已刷新共享授权与任务状态。',{exact:true}).waitFor();await button('新建目标').click();await page.getByLabel('存储位置',{exact:true}).selectOption('rclone');await remote.selectOption('archive');await page.getByLabel('目标名称',{exact:true}).fill('目录选择测试');
 }
 await page.getByLabel('远端路径',{exact:true}).fill('manual/new/path');await button('保存目标').click();await page.getByRole('heading',{name:'目录选择测试',exact:true}).waitFor();let target=(await workflow.targets())[0];assert.equal(target.ext.location.path,'manual/new/path');
 const task=await backupTask(workflow,1000,'data',target.id,{path:''});await button('刷新 Remote').click();await button('编辑目标').click();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'manual/new/path');
 await page.getByLabel('远端路径',{exact:true}).fill('photos');await browse();await enter('2026');await choose();await button('保存目标').click();await button('确认更新目标').waitFor();await button('返回编辑').click();assert.equal(await page.getByLabel('远端路径',{exact:true}).inputValue(),'photos/2026');
 await button('保存目标').click();await button('确认更新目标').click();await page.getByRole('complementary').waitFor({state:'detached'});target=(await workflow.targets())[0];assert.equal(target.ext.location.path,'photos/2026');assert.notEqual((await workflow.tasks()).find(t=>t.id===task.id).generationId,task.generationId);
 assert.equal((await page.content()).includes('UI-SERVER-SECRET'),false);assert.deepEqual(errors,[]);console.log(`PASS ${secure?'HTTPS':'HTTP'} directory picker: new/edit, manual paths, navigation, root/empty/missing/denied, revision conflict, stale response cancellation, restricted bucket, widths, focus, linked-task confirmation`);
}finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await workflow.close();await fs.rm(root,{recursive:true,force:true});}
