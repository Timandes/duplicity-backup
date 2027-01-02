import {syntheticDirectSource,syntheticOutputOps} from '../test-fixtures/direct-execution.mjs';
import {backupTask} from '../test-fixtures/acceptance.mjs';
import {entity} from '../test-fixtures/entities.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {checkUiFields} from './check-ui-fields.mjs';
import {checkRcloneUi} from './check-rclone-ui.mjs';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const {createStore}=await import(pathToFileURL(join(moduleRoot,'backup-store.mjs')));
const {createWorkflow}=await import(pathToFileURL(join(moduleRoot,'backup-workflow.mjs')));
const {createRcloneSources}=await import(pathToFileURL(join(moduleRoot,'backup-rclone-sources.mjs')));
const {createGatewayApp,PREFIX}=await import(pathToFileURL(join(moduleRoot,'backup-gateway.mjs')));
const {chromium}=await import(process.env.DB_PLAYWRIGHT_MODULE?pathToFileURL(process.env.DB_PLAYWRIGHT_MODULE+'/index.mjs').href:'./browser-tools/node_modules/playwright/index.mjs');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-ui-parity-')),secure=process.argv.includes('--https');
let server,browser,workflow,admin=true,shareFailure=false,engineFailure=false,releaseOperation;
const grants=[{id:'data',label:'数据',path:join(root,'share'),readable:true,writable:true}];await fs.mkdir(grants[0].path);
const shares={list:async()=>{if(shareFailure)throw Object.assign(Error(),{code:'authorization_unavailable',status:503});return grants;},resolve:async()=>grants[0],authorize:async()=>true};
try{
 const store=createStore({stateDir:join(root,'state')});
 const engine={obscure:async value=>'TEST-OBSCURE-'+value,status:async()=>({duplicity:{state:'ready',version:'duplicity 3.2.2'},rclone:{state:'missing'}}),stop:async()=>{},run:async({operation})=>{if(releaseOperation)await releaseOperation.promise;if(engineFailure)throw Object.assign(Error(),{code:'cli_auth_failed',status:502});return operation==='points'?[{id:'20261212T010000Z',time:'2026-12-12T01:00:00.000Z',type:'full',chain:'20261212T010000Z'}]:{completed:true};}};
 await fs.writeFile(join(root,'personal.conf'),'[personal_fixture]\ntype=s3\nsecret_access_key=PERSONAL-BROWSER-SECRET\n');
 const rcloneSources=createRcloneSources({shares,personal:{discover:async uid=>{assert.equal(uid,1000);return {sources:[{id:'standard',path:'/home/synthetic-user-with-a-long-account-name/.config/rclone/rclone.conf',state:'ready'},{id:'legacy',path:'/home/synthetic/.rclone.conf',state:'missing'}]};},read:async uid=>{assert.equal(uid,1000);return fs.readFile(join(root,'personal.conf'),'utf8');}},readNas:async(base,path,authorize)=>{await authorize(join(base,path),'read');return fs.readFile(join(base,path),'utf8');}});
 workflow=createWorkflow({store,shares,engine,rcloneSources,tempDir:join(root,'temp'),fileOps:{openDirectSource:syntheticDirectSource,...syntheticOutputOps}});
 const target=name=>workflow.createTarget(1000,entity('duplicity',{location:{kind:'native',url:'s3://example-'+name.toLowerCase()+'/archive'}},'目标 '+name));
 const a=await target('A'),b=await target('B');
 const first=await backupTask(workflow,1000,'data',a.id,{name:'任务 A',path:'alpha'});
 await backupTask(workflow,1000,'data',b.id,{name:'任务 B',path:'beta'});
 let tls;if(secure){execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(root,'key'),'-out',join(root,'cert'),'-subj','/CN=localhost','-days','1'],{stdio:'ignore'});tls={key:await fs.readFile(join(root,'key')),cert:await fs.readFile(join(root,'cert'))};}
 const app=createGatewayApp({workflow});server=(secure?https.createServer.bind(null,tls):http.createServer)((req,res)=>{for(const [key,value] of Object.entries({'x-trim-userid':'1000','x-trim-isadmin':String(admin),host:new URL('http://'+req.headers.host).hostname})){req.headers[key]=value;req.headersDistinct[key]=[value];}app(req,res);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:1050}});page.setDefaultTimeout(7000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto((secure?'https':'http')+'://127.0.0.1:'+server.address().port+PREFIX+'/');
 const row=name=>page.getByRole('row').filter({has:page.getByRole('button',{name,exact:true})});
 await checkRcloneUi({page,workflow,root});
 await page.getByRole('button',{name:'备份任务',exact:true}).click();
 // Regression: clicking the result cell must select the task, not just its title.
 await row('任务 B').getByRole('cell').last().click();
 await page.getByRole('heading',{name:'任务 B',exact:true}).waitFor();
 assert.equal(await row('任务 B').getAttribute('aria-selected'),'true');
 await page.getByRole('tab',{name:'运行记录',exact:true}).click();await row('任务 A').getByRole('cell').nth(1).click();
 assert.equal(await page.getByRole('tab',{name:'任务概览',exact:true}).getAttribute('aria-selected'),'true');
 assert.equal(await page.getByRole('group',{name:'项目支持'}).locator('svg').count(),2);
 await page.getByRole('button',{name:'备份目标',exact:true}).click();await row('目标 B').getByRole('cell').last().click();
 await page.getByRole('heading',{name:'目标 B',exact:true}).waitFor();assert.equal(await row('目标 B').getAttribute('aria-selected'),'true');
 assert.equal(await page.getByRole('complementary').count(),0);
 await page.getByRole('button',{name:'任务 B',exact:true}).click();await page.getByRole('heading',{name:'备份任务',exact:true}).waitFor();await page.getByRole('heading',{name:'任务 B',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑任务',exact:true}).click();await page.getByLabel('任务名称',{exact:true}).fill('未保存任务');await row('任务 A').getByRole('cell').last().click();
 await page.getByRole('dialog',{name:'放弃未保存的修改？'}).waitFor();await page.getByRole('button',{name:'继续编辑',exact:true}).click();assert.equal(await page.getByLabel('任务名称',{exact:true}).inputValue(),'未保存任务');
 await row('任务 A').getByRole('cell').last().click();await page.getByRole('button',{name:'放弃修改',exact:true}).click();await page.getByRole('heading',{name:'任务 A',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑任务',exact:true}).click();await page.getByLabel('挂载路径 1',{exact:true}).fill('../escape');await page.getByRole('button',{name:'下一步',exact:true}).click();
 await page.getByText('请填写共享内的有效相对路径。',{exact:true}).waitFor();assert.equal(await page.getByLabel('来源 1',{exact:true}).isVisible(),true);await page.getByRole('button',{name:'添加来源',exact:true}).click();
 assert.equal(await page.locator('.required-mark[aria-hidden="true"]').count()>0,true);
 assert.notEqual(await page.locator('.required-mark').first().evaluate(el=>getComputedStyle(el).color),await page.getByLabel('来源 1',{exact:true}).evaluate(el=>getComputedStyle(el.parentElement).color));
 await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();await page.getByRole('button',{name:'放弃修改',exact:true}).click();
 // A pending request pins selection. Once accepted the user can navigate during execution.
 const requestGate=Promise.withResolvers();
 await page.route('**/tasks/*/execute',async route=>{await requestGate.promise;await route.continue();},{times:1});
 releaseOperation=Promise.withResolvers();await page.getByRole('button',{name:'立即备份',exact:true}).click();await page.getByRole('button',{name:'开始备份',exact:true}).click();
 try{
  await page.waitForSelector('tr[aria-disabled="true"]');
  await row('任务 B').getByRole('cell').last().dispatchEvent('click');
  assert.equal(await row('任务 A').getAttribute('aria-selected'),'true');
  assert.equal(await row('任务 B').getAttribute('aria-disabled'),'true');
 }finally{requestGate.resolve();}
 await row('任务 A').getByText('正在运行',{exact:true}).waitFor();
 await row('任务 B').getByRole('cell').last().click();await page.getByRole('heading',{name:'任务 B',exact:true}).waitFor();
 await row('任务 A').getByRole('cell').last().click();
 releaseOperation.resolve();releaseOperation=null;
 await row('任务 A').getByText('成功',{exact:true}).waitFor();await page.getByRole('button',{name:'查看运行记录',exact:true}).click();
 await page.getByRole('button',{name:'详情',exact:true}).click();await page.getByRole('heading',{name:'运行详情',exact:true}).waitFor();await page.getByText('执行时目标',{exact:true}).waitFor();await page.getByRole('complementary').getByText('s3://example-a/archive',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();
 await page.getByRole('tab',{name:'任务概览',exact:true}).click();await page.getByRole('button',{name:'查看恢复点',exact:true}).click();await page.getByRole('button',{name:'读取恢复点',exact:true}).first().click();await page.getByRole('table',{name:'任务恢复点',exact:true}).waitFor();await page.setViewportSize({width:390,height:844});const restoreBounds=await page.getByRole('button',{name:'恢复到新目录',exact:true}).evaluate(el=>({button:el.getBoundingClientRect().right,card:el.closest('.card').getBoundingClientRect().right}));assert.equal(restoreBounds.button<=restoreBounds.card,true,'mobile restore action must fit inside its card');await page.setViewportSize({width:1440,height:1050});await page.getByRole('button',{name:'恢复到新目录',exact:true}).click();await page.getByLabel('恢复目标共享',{exact:true}).selectOption('data');await page.getByLabel('新目录相对路径',{exact:true}).fill('unsaved-restore');await page.getByRole('button',{name:'刷新恢复点',exact:true}).click();await page.getByRole('dialog',{name:'放弃未保存的修改？'}).waitFor();await page.getByRole('button',{name:'继续编辑',exact:true}).click();assert.equal(await page.getByLabel('新目录相对路径',{exact:true}).inputValue(),'unsaved-restore');await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();await page.getByRole('button',{name:'放弃修改',exact:true}).click();
 await page.getByRole('button',{name:'恢复到新目录',exact:true}).click();await page.locator('.panel time[datetime="2026-12-12T01:00:00.000Z"]').waitFor();await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();
 // Target edits use the reference's explicit linked-task confirmation.
 await page.getByRole('button',{name:'备份目标',exact:true}).click();await row('目标 A').getByRole('cell').last().click();await page.getByRole('button',{name:'编辑目标',exact:true}).click();await page.getByLabel('后端 URL',{exact:true}).fill('s3://example-a/moved');await page.locator('.section-head').filter({has:page.getByRole('button',{name:'编辑目标',exact:true})}).getByRole('button',{name:'测试连接',exact:true}).click();await page.getByRole('dialog',{name:'放弃未保存的修改？'}).waitFor();await page.getByRole('button',{name:'继续编辑',exact:true}).click();await page.getByLabel('后端 URL',{exact:true}).waitFor({state:'visible'});assert.equal(await page.getByLabel('后端 URL',{exact:true}).inputValue(),'s3://example-a/moved');await page.getByRole('button',{name:'保存目标',exact:true}).click();await page.getByRole('button',{name:'确认更新目标',exact:true}).waitFor();await page.getByRole('button',{name:'返回编辑',exact:true}).click();assert.equal(await page.getByLabel('后端 URL',{exact:true}).inputValue(),'s3://example-a/moved');
 await row('目标 B').getByRole('cell').last().click();await page.getByRole('button',{name:'放弃修改',exact:true}).click();await page.getByRole('heading',{name:'目标 B',exact:true}).waitFor();
 engineFailure=true;await page.locator('.section-head').filter({has:page.getByRole('button',{name:'编辑目标',exact:true})}).getByRole('button',{name:'测试连接',exact:true}).click();await page.getByRole('complementary').getByRole('alert').waitFor();await page.getByText('认证或解密失败，请检查凭据。',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();engineFailure=false;
 // Mobile modal includes the import textarea in focus containment.
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();await page.getByRole('tab',{name:'粘贴文本',exact:true}).click();const textarea=page.getByLabel('导入配置文本',{exact:true});await textarea.fill('[one]\ntype=s3');await textarea.focus();await page.keyboard.press('Tab');assert.equal(await page.getByRole('button',{name:'取消',exact:true}).evaluate(el=>el===document.activeElement),true);await page.getByRole('button',{name:'预览导入',exact:true}).focus();await page.keyboard.press('Tab');assert.equal(await page.getByRole('button',{name:'关闭操作面板',exact:true}).evaluate(el=>el===document.activeElement),true);
 await page.keyboard.press('Escape');await page.getByRole('button',{name:'放弃修改',exact:true}).click();await page.setViewportSize({width:1440,height:1050});
 await workflow.importRclone(1000,{config:'[one]\ntype=s3',names:['one'],expectedRevision:(await workflow.rcloneRemotes()).revision});await page.getByRole('button',{name:'刷新 Remote',exact:true}).click();await page.getByRole('button',{name:'新建目标',exact:true}).click();await page.getByLabel('目标名称',{exact:true}).fill('Rclone 配置');await page.getByLabel('存储位置',{exact:true}).selectOption('rclone');await page.getByLabel('Remote 名称',{exact:true}).selectOption('one');await page.getByRole('button',{name:'保存目标',exact:true}).click();await page.getByRole('heading',{name:'Rclone 配置',exact:true}).waitFor();await page.getByRole('button',{name:'编辑目标',exact:true}).click();assert.equal(await page.getByLabel('rclone 配置',{exact:true}).count(),0);assert.equal(await page.getByLabel('Remote 名称',{exact:true}).getByRole('option',{name:'two',exact:true}).count(),0);await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();
 await page.getByRole('button',{name:'备份任务',exact:true}).click();await page.getByRole('button',{name:'编辑任务',exact:true}).click();await page.getByLabel('任务名称',{exact:true}).fill('旧草稿');const original=(await workflow.tasks()).find(t=>t.id===first.id);await workflow.updateTask(1000,original.id,{name:'服务端已更新',type:original.type,processorId:original.processorId,ext:original.ext,targetId:a.id,expectedRevision:original.revision});await page.getByRole('button',{name:'刷新共享与任务',exact:true}).click();
 await page.getByText('配置已更新；未保存草稿保留，提交时仍校验原版本。',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('任务名称',{exact:true}).inputValue(),'旧草稿');
 await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();await page.getByRole('button',{name:'放弃修改',exact:true}).click();
 shareFailure=true;await page.getByRole('button',{name:'刷新共享与任务',exact:true}).click();await page.getByText('缺少共享授权或访问权限，请在应用设置中授权目录后刷新。',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'立即备份',exact:true}).isDisabled(),true);assert.equal(await page.getByRole('table',{name:'备份任务列表',exact:true}).isVisible(),true);await page.getByRole('button',{name:'设置',exact:true}).click();
 await page.getByText('无法检查飞牛共享授权。',{exact:true}).waitFor();shareFailure=false;await page.getByRole('button',{name:'备份任务',exact:true}).click();
 admin=false;await page.getByRole('button',{name:'刷新共享与任务',exact:true}).click();await page.getByRole('heading',{name:'需要当前飞牛管理员授权',exact:true}).waitFor();assert.equal(await page.getByRole('table').count(),0);admin=true;await page.getByRole('button',{name:'重新检查',exact:true}).click();await page.getByRole('table',{name:'备份任务列表',exact:true}).waitFor();
 await row('任务 B').getByRole('button',{name:'任务 B',exact:true}).focus();await page.keyboard.press('Enter');await page.getByRole('heading',{name:'任务 B',exact:true}).waitFor();await page.getByRole('button',{name:'删除任务',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();await page.getByRole('heading',{name:'服务端已更新',exact:true}).waitFor();assert.equal(await row('服务端已更新').getAttribute('aria-selected'),'true');
 const freshTask=(await workflow.tasks()).find(t=>t.id===first.id);releaseOperation=Promise.withResolvers();const externalBackup=await workflow.submit(1000,freshTask.id,{expectedRevision:freshTask.revision});await page.getByRole('button',{name:'刷新共享与任务',exact:true}).click();await row('服务端已更新').getByText('正在运行',{exact:true}).waitFor();releaseOperation.resolve();releaseOperation=null;assert.equal(externalBackup.taskId,first.id);await row('服务端已更新').getByText('成功',{exact:true}).waitFor();
 await checkUiFields({page,workflow});
 assert.deepEqual(errors,[]);await fs.mkdir('dist/validation',{recursive:true});await page.screenshot({path:'dist/validation/ui-parity-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);await page.screenshot({path:'dist/validation/ui-parity-mobile.png',fullPage:true});
 console.log((secure?'HTTPS':'HTTP')+' PASS: reference UI regression, task/target whole-row selection, keyboard, busy/dirty guards, forms, history, recovery, stale drafts and identity loss');
}finally{releaseOperation?.resolve?.();await browser?.close();if(server)await new Promise(r=>server.close(r));await workflow?.close();await fs.rm(root,{recursive:true,force:true});}
