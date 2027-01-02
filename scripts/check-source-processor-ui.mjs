import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {chromium} from './browser-tools/node_modules/playwright/index.mjs';
import {execute as runTask} from '../test-fixtures/acceptance.mjs';
import {entity,taskBody} from '../test-fixtures/entities.mjs';
import {createGatewayApp,PREFIX} from '../backup-gateway.mjs';
import {decodeConfigPackage,encodeConfigPackage} from '../backup-config-package.mjs';

const root=await fs.mkdtemp(join(os.tmpdir(),'db-model-ui-'));
const share={id:'data',label:'数据',path:root,readable:true,writable:true};
let ready=false,browser,pointGate;
const shares={list:async()=>ready?[share]:[],resolve:async()=>share,authorize:async()=>true};
const point={id:'20261229T010000Z',time:'2026-12-29T01:00:00.000Z',type:'full',chain:'20261229T010000Z'};
const engine={
 status:async()=>({duplicity:{state:ready?'ready':'missing'},rclone:{state:'missing'}}),
 stop:async()=>{},run:async({operation})=>{assert.equal(operation,'points');
  if(pointGate){pointGate.started.resolve();await pointGate.release.promise;}
  return [point];}
};
const app=createGatewayApp({stateDir:join(root,'state'),tempDir:join(root,'tmp'),shares,engine,personalImport:false});
const flow=app.locals.workflow;
const server=http.createServer((req,res)=>{
 for(const [key,value] of [['x-trim-userid','1000'],['x-trim-isadmin','true']]){
  req.headers[key]=value;req.headersDistinct[key]=[value];
 }
 app(req,res);
});
try{
 await new Promise((resolve,reject)=>server.on('error',reject).listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port+PREFIX+'/';
 if(process.argv.includes('--serve')){
  ready=true;console.log(url);await new Promise(resolve=>process.once('SIGINT',resolve));
 }else{
  browser=await chromium.launch();
  const context=await browser.newContext({viewport:{width:1440,height:1050}});
  const page=await context.newPage();
  page.setDefaultTimeout(7000);
  const errors=[],requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',req=>requests.push(req));
  const button=name=>page.getByRole('button',{name,exact:true}),click=name=>button(name).click();
  const field=name=>page.getByLabel(name,{exact:true}),shown=text=>page.getByText(text,{exact:true}).first().waitFor();
  const saved=async name=>{await click(name);await page.locator('.panel').waitFor({state:'hidden'});};
  const screenshot=name=>page.screenshot({path:'dist/validation/'+name+'.png',fullPage:true});
  await fs.mkdir('dist/validation',{recursive:true});
  await page.goto(url);
  await click('设置');
  await shown('共享授权');
  assert.ok(await button('导出配置').isEnabled(),'configuration export requires no shares or Duplicity');
  assert.ok(await button('导入配置').isEnabled());
  const password='private-ui-test-value';
  await click('导出配置');
  await field('任务名称').fill('配置快照');
  await field('加密口令').fill(password);
  await field('确认口令').fill(password);
  await click('创建并执行');
  await page.getByRole('table',{name:'备份任务列表'}).getByText('配置快照').waitFor();
  const [task]=await flow.tasks();
  assert.equal(task.type,'export-config');
  assert.equal(task.schedule,null);
  const downloading=page.waitForEvent('download');
  await click('下载文件');
  const download=await downloading,bytes=await fs.readFile(await download.path());
  assert.equal((await decodeConfigPackage(bytes,password)).tasks[0].id,task.id);
  assert.equal(requests.find(req=>req.url().endsWith('/api/download')).method(),'POST');
  assert.ok(requests.every(req=>!req.url().includes(password)&&!req.url().includes('token=')));
  await click('设置');await click('导入配置');
  await field('配置包').setInputFiles({name:download.suggestedFilename(),mimeType:'application/octet-stream',buffer:bytes});
  await field('解密口令').fill(password);await click('预览配置');
  await page.locator('.panel').getByText('配置快照',{exact:true}).waitFor();
  assert.match(await page.locator('.panel').innerText(),/暂停/);
  assert.doesNotMatch(await page.locator('.panel').innerText(),/private-ui-test-value/);
  await screenshot('configuration-preview');
  // Lose the accepted apply response and the first status read. The real server
  // must continue and the client must identify this operation before success.
  await page.route('**/api/config/import/apply',async route=>{await route.fetch();await route.abort();},{times:1});
  await page.route('**/api/config/import/status',route=>route.abort(),{times:1});
  const statusFailure=page.waitForEvent('requestfailed',req=>req.url().endsWith('/config/import/status'));
  await click('确认替换配置');await statusFailure;await shown('正在核对导入状态');
  await page.reload();await shown('配置已导入，请核对后重新启用计划。');
  await click('设置');
  assert.equal((await flow.tasks())[0].id,task.id);
  assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('private-ui-test-value')),false);
  ready=true;await click('刷新共享授权');await shown('数据');
  await click('来源');
  await click('新建来源');await field('共享内相对路径').fill('auto/photos');await saved('保存来源');
  await click('数据/auto/photos');await click('编辑来源');
  await field('共享内相对路径').fill('auto/documents');await saved('保存来源');
  assert.ok(await button('数据/auto/photos').isVisible(),'editing other fields preserves the saved name');
  await click('编辑来源');await field('来源名称').fill('  ');await saved('保存来源');
  await button('数据/auto/documents').waitFor();
  assert.ok(await button('数据/auto/documents').isVisible(),'clearing a name regenerates from the current source');
  await click('新建来源');await field('来源类型').selectOption('file');
  await field('共享内相对路径').fill('auto/list.txt');await saved('保存来源');
  await button('数据/auto/list.txt').waitFor();
  assert.ok(await button('数据/auto/list.txt').isVisible());
  for(const [name,type,path] of [['照片','directory','photos'],['清单','file','list.txt']]){
   await click('新建来源');await field('来源类型').selectOption(type);
   await field('来源名称').fill(name);await field('共享内相对路径').fill(path);await saved('保存来源');
  }
  const sources=await flow.sources(),photos=sources.find(s=>s.name==='照片'),list=sources.find(s=>s.name==='清单');
  assert.deepEqual(list.ext.input,{kind:'shared-file',path:'list.txt',shareId:'data'});
  await click('处理器');
  await click('新建处理器');await field('处理器类型').selectOption('nop');await saved('保存处理器');
  await click('NOP · 直接传递');await click('编辑处理器');
  await field('处理器名称').fill(' 自定义处理器 ');await saved('保存处理器');
  await click('自定义处理器');await click('编辑处理器');
  await field('处理器名称').fill('');await saved('保存处理器');
  const autoNop=(await flow.processors()).find(p=>p.name==='NOP · 直接传递');
  assert.ok(autoNop);
  await click('新建处理器');await field('处理器类型').selectOption('compression');
  await page.locator('select[name=direction]').selectOption('decompress');await saved('保存处理器');
  await button('gzip 解压').waitFor();
  assert.ok(await button('gzip 解压').isVisible());
  await click('新建处理器');await field('处理器类型').selectOption('chain');
  await field('节点 1').selectOption(autoNop.id);await saved('保存处理器');
  await button('处理链').waitFor();
  assert.ok(await button('处理链').isVisible());
  await page.reload();await click('处理器');assert.ok(await button('gzip 解压').isVisible());
  const all=await flow.processors(),seal=all.find(p=>p.type==='encryption'),archive=all.find(p=>p.type==='archive');
  assert.equal(seal.ext.credentialConfigured,true);
  await click(seal.name);await click('编辑处理器');assert.equal(await field('加密口令').inputValue(),'');
  await field('处理器名称').fill('配置加密');await saved('保存处理器');
  const edited=requests.find(req=>req.url().endsWith('/processors/'+seal.id)&&req.method()==='PUT');
  assert.deepEqual(edited.postDataJSON().ext,{schemaVersion:1,format:'aes-256-gcm',direction:'encrypt'});
  await click('新建处理器');await field('处理器名称').fill('归档并加密');await field('处理器类型').selectOption('chain');
  await field('节点 1').selectOption(seal.id);await click('添加节点');await field('节点 2').selectOption(archive.id);
  assert.ok(await button('保存处理器').isDisabled(),'cannot archive encrypted bytes as a file tree');
  await click('上移节点 2');await saved('保存处理器');
  const chain=(await flow.processors()).find(p=>p.name==='归档并加密');
  assert.deepEqual(chain.ext.nodes,[{nodeId:'node-2',processorId:archive.id},{nodeId:'node-1',processorId:seal.id}]);
  await click('新建处理器');await field('处理器名称').fill('每周全量');await field('处理器类型').selectOption('duplicity');
  await field('GPG 口令加密').check();await field('加密口令').fill(password);await field('确认口令').fill(password);
  await saved('保存处理器');await click('编辑处理器');
  assert.equal(await field('加密口令').inputValue(),'');
  await saved('保存处理器');
  const dup=(await flow.processors()).find(p=>p.type==='duplicity');
  assert.deepEqual(dup.ext.encryption,{enabled:true,credentialConfigured:true});
  await click('备份目标');await click('新建目标');await field('目标类型').selectOption('duplicity');
  await field('存储位置').selectOption('native');await field('后端 URL').fill('s3://fixture/backups');
  await field('sessionToken').fill('temporary-value');await saved('保存目标');
  const repository=(await flow.targets()).find(t=>t.type==='duplicity');
  assert.equal(repository.ext.location.kind,'native');
  await click('编辑目标');await click('更换凭据');await field('accessKey').fill('fixture');
  await field('secretKey').fill('fixture-secret');
  await field('清除已保存的 Session Token').check();assert.ok(await field('sessionToken').isDisabled());
  await saved('保存目标');
  const rotated=requests.find(req=>req.url().endsWith('/targets/'+repository.id)&&req.method()==='PUT');
  assert.deepEqual(rotated.postDataJSON().ext.location.credentials,{accessKey:'fixture',secretKey:'fixture-secret',sessionToken:null});
  await click('备份任务');await click('新建任务');await field('任务名称').fill('家庭资料');
  await field('来源 1').selectOption(photos.id);await field('挂载路径 1').fill('photos');
  await click('添加来源');await field('来源 2').selectOption(list.id);await field('挂载路径 2').fill('photos/data');
  await click('下一步');await page.locator('.panel [role=alert]').waitFor();
  await field('挂载路径 2').fill('list.txt');await click('上移来源 2');
  await screenshot('task-sources');
  await click('下一步');await field('处理器').selectOption(dup.id);await click('下一步');
  await field('备份目标').selectOption(repository.id);await click('下一步');
  assert.doesNotMatch(await page.locator('.limits').textContent(),/64 MiB/);
  await saved('保存任务');
  await click('新建任务');await field('任务名称').fill('归档限制');await field('来源 1').selectOption(photos.id);
  await click('下一步');await field('处理器').selectOption(chain.id);await click('下一步');
  const downloadTarget=(await flow.targets()).find(t=>t.type==='download');
  await field('备份目标').selectOption(downloadTarget.id);await click('下一步');
  assert.match(await page.locator('.limits').textContent(),/流式处理.*128/);assert.doesNotMatch(await page.locator('.limits').textContent(),/64 MiB|65536|暂存/);
  await click('关闭操作面板');await click('放弃修改');
  const backup=(await flow.tasks()).find(t=>t.type==='backup');
  assert.deepEqual(backup.ext.sources,[{sourceId:list.id,mountPath:'list.txt'},{sourceId:photos.id,mountPath:'photos'}]);
  assert.equal(backup.processorId,dup.id);
  await page.getByRole('tab',{name:'任务概览'}).waitFor();await screenshot('task-overview');
  await click('保留策略');await click('预览清理');await field('链清理预览').waitFor();await click('取消');
  await click('编辑任务');await field('任务名称').fill('保留草稿');
  const {type,ext,processorId,targetId,revision:expectedRevision}=backup;
  await flow.updateTask(1000,backup.id,{type,ext,processorId,targetId,expectedRevision,name:'另一个窗口'});
  await click('刷新共享与任务');await button('另一个窗口').waitFor();
  for(let i=0;i<3;i++)await click('下一步');
  await click('保存修改');await page.locator('.panel [role=alert]').filter({hasText:'任务已变化'}).waitFor();
  await click('关闭操作面板');await click('继续编辑');await page.locator('.panel').getByText('保留草稿',{exact:true}).waitFor();
  await click('关闭操作面板');await click('放弃修改');
  await click('恢复点与恢复');await click('读取恢复点');await click('恢复到新目录');await field('新目录相对路径').fill('restored');await click('下一步');
  assert.equal((await flow.sources()).some(s=>s.type==='duplicity-point'),false);
  const counts=async()=>Promise.all([flow.sources(),flow.processors(),flow.targets()]).then(groups=>groups.map(x=>x.length));
  const before=await counts();
  await page.route('**/api/tasks',route=>route.request().method()==='POST'?route.fulfill({status:409,json:{error:'invalid_task'}}):route.continue());
  await click('创建恢复任务');await page.locator('.panel [role=alert]').waitFor();
  assert.deepEqual(await counts(),before);
  await page.unroute('**/api/tasks');await saved('创建恢复任务');
  const restore=(await flow.tasks()).find(t=>t.type==='restore');
  assert.equal((await flow.targets()).find(t=>t.id===restore.targetId).ext.path,'restored');
  const existing=await counts();
  await click('另一个窗口');await click('恢复点与恢复');await click('读取恢复点');await click('恢复到新目录');
  await field('新目录相对路径').fill('restored');await click('下一步');
  await page.route('**/api/tasks',route=>route.fulfill({status:409,json:{error:'invalid_task'}}),{times:1});
  await click('创建恢复任务');await page.locator('.panel [role=alert]').waitFor();
  assert.deepEqual(await counts(),existing,'keep reused definitions after failed restore save');
  await click('关闭操作面板');await click('放弃修改');
  await click('备份目标');await click('新建目标');await field('目标类型').selectOption('file');
  await field('存储位置').selectOption('local');await field('目标共享').selectOption('data');
  await field('目标相对路径').fill('config');await saved('保存目标');
  const file=(await flow.targets()).find(t=>t.type==='file');
  await click('设置');await click('导出配置');await field('任务名称').fill('定时配置快照');
  await page.locator('select[name=targetId]').selectOption(file.id);
  await field('加密口令').fill(password);await field('确认口令').fill(password);
  await click('创建并设置计划');await field('启用定时执行').check();await saved('保存定时设置');
  const scheduled=(await flow.tasks()).find(t=>t.targetId===file.id);
  assert.equal(scheduled.executionUid,1000);
  assert.equal(scheduled.schedule.enabled,true);
  assert.equal(scheduled.type,'export-config');
  assert.equal(scheduled.lastRun,undefined);
  await click('保留策略');
  assert.equal(await field('保留规则').locator('option[value=files]').count(),1,'file targets need version retention');
  await field('保留规则').selectOption('files');await saved('保存保留策略');
  assert.deepEqual((await flow.tasks()).find(t=>t.id===scheduled.id).retention,{mode:'files',count:2});
  await click('编辑任务');await field('任务名称').fill('定时配置快照 2');
  for(let i=0;i<3;i++)await click('下一步');
  await saved('保存修改');
  const update=requests.find(req=>req.url().endsWith('/tasks/'+scheduled.id)&&req.method()==='PUT');
  assert.equal('schedule' in update.postDataJSON(),false);
  assert.equal((await flow.tasks()).find(t=>t.id===scheduled.id).schedule.enabled,true);
  await click('处理器');await click('新建处理器');await field('处理器名称').fill('双重压缩');
  await field('处理器类型').selectOption('chain');
  const compression=all.find(p=>p.type==='compression');
  await field('节点 1').selectOption(compression.id);await click('添加节点');await field('节点 2').selectOption(compression.id);
  await saved('保存处理器');
  assert.deepEqual((await flow.processors()).find(p=>p.name==='双重压缩').ext.nodes,
   [{nodeId:'node-1',processorId:compression.id},{nodeId:'node-2',processorId:compression.id}]);
  await click('删除处理器');await saved('确认删除');
  await click('备份任务');
  await field('任务类型筛选').selectOption('backup');
  assert.ok(await button('另一个窗口').isVisible());
  await page.setViewportSize({width:320,height:844});await click('新建任务');await field('任务名称').fill('移动端草稿');
  await click('关闭操作面板');await click('继续编辑');assert.equal(await field('任务名称').inputValue(),'移动端草稿');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await click('关闭操作面板');await click('放弃修改');
  await field('任务类型筛选').selectOption('all');await click('定时配置快照 2');
  await click('保留策略');await field('保留规则').selectOption('all');await saved('保存保留策略');
  await click('编辑任务');await click('下一步');await click('下一步');
  const downloadId=(await flow.targets()).find(t=>t.type==='download').id;
  assert.equal(await field('备份目标').locator('option[value="'+downloadId+'"]:enabled').count(),0,
   'scheduled exports must not switch to a browser download without disabling the schedule first');
  // Keep a real points Run active at the test engine boundary. Other
  // windows must notice an import through their normal background refresh.
  await click('关闭操作面板');
  await page.setViewportSize({width:1440,height:1050});
  const gate=pointGate={started:Promise.withResolvers(),release:Promise.withResolvers()};
  const current=(await flow.tasks()).find(t=>t.id===backup.id);
  const original=(await flow.tasks()).find(t=>t.id===task.id);
  const renamed=await flow.updateTask(1000,original.id,{
   type:original.type,expectedRevision:original.revision,name:'导入前名称',
   ext:original.ext,processorId:original.processorId,targetId:original.targetId
  });
  const reading=flow.points(1000,backup.id,{expectedRevision:current.revision}).catch(error=>{
   if(error.code!=='operation_interrupted')throw error;
  });
  const editor=await page.context().newPage(),runner=await context.newPage(),revised=await context.newPage();
  for(const tab of [editor,runner,revised]){
   tab.setDefaultTimeout(7000);tab.on('pageerror',e=>errors.push(e.message));
  }
  const press=(tab,name)=>tab.getByRole('button',{name,exact:true}).click();
  let draftHidden,sidebarSeparated;
  try{
   await Promise.race([gate.started.promise,reading.then(()=>{throw Error('points did not reach engine');})]);
   await Promise.all([editor.goto(url),runner.goto(url),revised.goto(url)]);
   await press(revised,renamed.name);await press(revised,'立即导出');
   await revised.getByRole('button',{name:'开始导出'}).waitFor();
   await press(editor,'处理器');await press(editor,'新建处理器');
   await editor.getByLabel('处理器名称',{exact:true}).fill('保留未提交的处理器');
   await editor.getByLabel('备份方式').selectOption('full-only');
   await press(runner,current.name);await press(runner,'立即备份');
   await runner.getByRole('button',{name:'开始备份'}).waitFor();
   const sidebar=runner.locator('nav .target');
   sidebarSeparated=await sidebar.evaluate(el=>el.querySelector('.caption').getBoundingClientRect().top>=el.querySelector('b').getBoundingClientRect().bottom);
   await click('设置');await click('导入配置');
   await field('配置包').setInputFiles({name:download.suggestedFilename(),mimeType:'application/octet-stream',buffer:bytes});
   await field('解密口令').fill(password);await click('预览配置');await click('确认替换配置');
   for(const tab of [runner,editor,revised])await tab.getByText('正在核对导入状态',{exact:true}).waitFor();
   const draft=editor.locator('.panel');
   draftHidden=!(await draft.isVisible())&&await draft.evaluate(node=>node.inert);
  }finally{gate.release.resolve();pointGate=null;await reading;}
  await shown('配置已导入，请核对后重新启用计划。');
  await runner.getByRole('button',{name:'配置快照',exact:true}).waitFor();
  await editor.getByLabel('处理器名称',{exact:true}).waitFor();
  await revised.getByRole('button',{name:'配置快照',exact:true}).waitFor();
  const staleRevision=await revised.getByRole('button',{name:'开始导出'}).isVisible();
  const staleConfirmation=await runner.getByRole('button',{name:'开始备份'}).isVisible();
  const recorded={
   draftHidden,sidebarSeparated,staleConfirmation,staleRevision,
   name:await editor.getByLabel('处理器名称',{exact:true}).inputValue(),
   mode:await editor.getByLabel('备份方式').inputValue(),
   review:await editor.getByText(/草稿.*核对/).first().isVisible()
  };
  await click('备份任务');await field('任务类型筛选').selectOption('backup');await click('刷新共享与任务');
  await shown('已刷新共享授权与任务状态。');
  recorded.otherDetails=await button('编辑任务').isVisible();
  recorded.otherExecution=await button('立即导出').isVisible();
  assert.deepEqual(recorded,{draftHidden:true,sidebarSeparated:true,staleConfirmation:false,staleRevision:false,name:'保留未提交的处理器',mode:'full-only',review:true,otherDetails:false,otherExecution:false});
  assert.ok(await button('立即备份').isDisabled());
  await press(editor,'关闭操作面板');await press(editor,'继续编辑');
  assert.equal(await editor.getByLabel('处理器名称',{exact:true}).inputValue(),'保留未提交的处理器');
  await press(runner,'立即导出');
  const execute=runner.waitForRequest(req=>req.url().endsWith('/execute'));
  await press(runner,'开始导出');
  const submitted=await execute;
  assert.equal(submitted.url(),url+'api/tasks/'+task.id+'/execute');
  assert.deepEqual(submitted.postDataJSON(),{expectedRevision:task.revision});
  await runner.getByRole('button',{name:'下载文件'}).waitFor();
  const durable=await flow.createTarget(1000,entity('file',{location:{kind:'native',url:'s3://fixture/schedule'}}));
  const repeat=await flow.createTask(1000,taskBody(task.ext.sources[0].sourceId,task.processorId,durable.id,{type:'export-config',name:'旧窗口定时导出'}));
  const scheduledRepeat=await flow.saveSchedule(1000,repeat.id,{schedule:{mode:'cron',timeZone:'UTC',expression:'0 0 * * *',enabled:true},expectedRevision:repeat.revision});
  const packageRun=await runTask(flow,1000,task);
  const {file:stored}=await flow.readDownload(1000,packageRun.result.downloadToken);
  const fork=await decodeConfigPackage(await stored.readFile(),password).finally(()=>stored.close());
  // Idle windows miss the entire maintenance interval. The imported
  // fork deliberately collides on ID, revision and generation.
  const idle=await context.newPage(),draft=await context.newPage(),mixed=await context.newPage(),planner=await context.newPage(),writer=await context.newPage();
  for(const tab of [idle,draft,mixed,planner,writer]){
   tab.setDefaultTimeout(7000);tab.on('pageerror',e=>errors.push(e.message));
   await tab.goto(url);await tab.getByRole('button',{name:'配置快照',exact:true}).waitFor();
  }
  await press(idle,'立即导出');
  await press(planner,repeat.name);await press(planner,'定时设置');
  assert.ok(await planner.getByLabel('启用定时执行').isChecked());
  await press(draft,'编辑任务');await draft.getByLabel('任务名称',{exact:true}).fill('未保存的旧草稿');
  const resume=Promise.withResolvers();
  await press(mixed,'设置');await mixed.getByLabel('定时执行并发',{exact:true}).fill('7');
  await mixed.route('**/api/settings',async route=>{await resume.promise;await route.continue();},{times:1});
  const partial=mixed.waitForResponse(r=>r.url().endsWith('/settings'));
  const split=mixed.waitForRequest(r=>r.url().endsWith('/settings'));
  await press(mixed,'刷新共享授权');await split;
  // Hold the post-write refresh until the instance changes. Its success
  // callback must not open a schedule for a task from the previous catalog.
  await press(writer,'设置');await press(writer,'导出配置');
  await writer.locator('select[name=targetId]').selectOption(durable.id);
  await writer.getByLabel('加密口令',{exact:true}).fill(password);
  await writer.getByLabel('确认口令',{exact:true}).fill(password);
  await writer.route('**/api/status',async route=>{await resume.promise;await route.continue();},{times:1});
  const refreshing=writer.waitForRequest(r=>r.url().endsWith('/api/status'));
  await press(writer,'创建并设置计划');await refreshing;
  await writer.locator('.panel').waitFor({state:'detached'});
  assert.equal((await flow.tasks()).length,fork.tasks.length+1);

  // Keep both catalog views polling through real maintenance. After the
  // user discards a stale draft, a fresh operation uses the new instance.
  engine.status=async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}});
  engine.testRclone=async()=>{};
  const blocking=pointGate={started:Promise.withResolvers(),release:Promise.withResolvers()};
  engine.runFile=async({operation})=>{
   assert.equal(operation,'list');blocking.started.resolve();await blocking.release.promise;return [];
  };
  const active=flow.points(1000,repeat.id,{expectedRevision:scheduledRepeat.revision}).catch(error=>{
   if(error.code!=='operation_interrupted')throw error;
  });
  const tester=await context.newPage(),reader=await context.newPage();
  await Promise.race([blocking.started.promise,active.then(()=>{throw Error('file listing did not start');})]);
  for(const tab of [tester,reader]){
   tab.setDefaultTimeout(7000);tab.on('pageerror',e=>errors.push(e.message));
   await tab.goto(url);await tab.getByRole('button',{name:repeat.name,exact:true}).waitFor();
  }
  await press(tester,'备份目标');await press(tester,durable.name);await press(tester,'编辑目标');
  await tester.getByLabel('目标名称',{exact:true}).fill('旧目标草稿');
  await press(reader,repeat.name);await press(reader,'恢复点与恢复');await press(reader,'保留策略');
  await reader.getByLabel('保留规则',{exact:true}).selectOption('files');
  fork.tasks[0].name='完全相同版本的新配置';
  const {uploadId}=await flow.uploadConfig(1000,await encodeConfigPackage(fork,password));
  const {token}=await flow.previewConfig(1000,{uploadId,password});
  await flow.applyConfig(1000,{token});
  try{for(const tab of [tester,reader])await tab.getByText('正在核对导入状态',{exact:true}).waitFor();}
  finally{blocking.release.resolve();pointGate=null;await active;}
  for(let i=0;i<200&&(await flow.configImportStatus(1000)).operation.state==='running';i++)await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal((await flow.configImportStatus(1000)).operation.state,'succeeded');
  resume.resolve();
  assert.equal((await partial).status(),409,'split catalog refresh must be conditional');
  await writer.getByText(/应用配置已切换/).waitFor();
  assert.equal(await writer.getByRole('form',{name:'定时设置'}).count(),0,'no stale schedule panel after a committed write');
  assert.ok(await writer.getByRole('button',{name:'导出配置',exact:true}).isVisible());
  const currentInstance=(await flow.status()).configurationInstance;
  async function discardThenRead(tab,label,suffix){
   await tab.locator('.panel').getByText(/草稿.*重新打开/).first().waitFor();
   await press(tab,label);
   const response=tab.waitForResponse(r=>r.url().endsWith(suffix),{timeout:3000}).catch(()=>null);
   await press(tab,'放弃修改');
   const result=await response;
   return [result?.status(),result?.request().headers()['x-db-instance']];
  }
  assert.deepEqual(await Promise.all([
   discardThenRead(tester,'测试连接','/targets/'+durable.id+'/test'),
   discardThenRead(reader,'读取恢复点','/tasks/'+repeat.id+'/points')
  ]),[[200,currentInstance],[200,currentInstance]]);
  assert.equal(await writer.locator('.panel').count(),0,'the completed form must not become a stale draft');
  await tester.getByText('目标读取成功').waitFor();
  await reader.getByText('此仓库代次还没有恢复点').waitFor();
  await mixed.getByRole('button',{name:'放弃旧并发设置'}).waitFor();
  assert.equal(await mixed.getByLabel('定时执行并发',{exact:true}).inputValue(),'7');
  assert.ok(await mixed.getByRole('button',{name:'保存调度设置'}).isDisabled());
  await press(mixed,'放弃旧并发设置');
  assert.equal(await mixed.getByLabel('定时执行并发',{exact:true}).inputValue(),String(fork.settings.scheduledConcurrency));
  const staleSchedule=planner.waitForResponse(r=>r.url().endsWith('/schedule'));
  await press(planner,'保存定时设置');assert.equal((await staleSchedule).status(),409);
  assert.equal((await flow.tasks()).find(row=>row.id===repeat.id).schedule.enabled,false);
  const rejected=idle.waitForResponse(r=>r.url().endsWith('/execute'));
  await press(idle,'开始导出');assert.equal((await rejected).status(),409);
  await idle.getByRole('button',{name:fork.tasks[0].name,exact:true}).waitFor();
  assert.ok(!(await idle.getByRole('button',{name:'开始导出'}).isVisible()));
  assert.deepEqual(await flow.runs(task.id),[]);
  await press(draft,'刷新共享与任务');
  await draft.locator('.panel').getByText(/草稿.*重新打开/).first().waitFor();
  assert.equal(await draft.getByLabel('任务名称',{exact:true}).inputValue(),'未保存的旧草稿');
  assert.ok(await draft.getByRole('button',{name:'下一步',exact:true}).isDisabled());
  // Reopen directly over the old panel. Reusing its React state after
  // discarding would re-authorize an old draft under a fresh instance.
  await press(draft,'编辑任务');await press(draft,'放弃修改');
  assert.equal(await draft.getByLabel('任务名称',{exact:true}).inputValue(),fork.tasks[0].name);
  await press(idle,'立即导出');await press(idle,'开始导出');
  await idle.getByRole('button',{name:'下载文件'}).waitFor();
  assert.equal((await flow.runs(task.id)).length,1);
  // A committed form must not become a retry button after a failed read.
  await press(idle,'设置');await press(idle,'导出配置');
  const once='刷新失败时仅导出一次',writes=[];
  idle.on('request',r=>{if(r.method()==='POST'&&/\/(tasks|execute)$/.test(r.url()))writes.push(r.url());});
  await idle.getByLabel('任务名称',{exact:true}).fill(once);
  await idle.getByLabel('加密口令',{exact:true}).fill(password);
  await idle.getByLabel('确认口令',{exact:true}).fill(password);
  await idle.route('**/api/settings',route=>route.fulfill({status:503,json:{error:'storage_unavailable'}}),{times:1});
  await press(idle,'创建并执行');
  await idle.getByRole('status').filter({hasText:'刷新失败'}).waitFor();
  const submitAgain=idle.getByRole('button',{name:'创建并执行'});
  if(await submitAgain.isVisible()&&await submitAgain.isEnabled())await submitAgain.click();
  await idle.locator('.panel').waitFor({state:'hidden'});
  assert.equal(writes.length,2,'expected exactly one creation and one execution');
  const created=(await flow.tasks()).filter(row=>row.name===once);
  assert.equal(created.length,1);assert.equal((await flow.runs(created[0].id)).length,1);
  await idle.getByRole('status').filter({hasText:/已提交.*刷新失败/}).waitFor();
  await press(idle,'刷新共享授权');await idle.getByText('已刷新共享授权与任务状态。').waitFor();
  await press(idle,'备份任务');
  await idle.getByRole('button',{name:once,exact:true}).waitFor();
  assert.deepEqual(errors,[]);console.log('PASS canonical UI: automatic source/processor names, name clearing and reload, empty install export/download/import, masked edits, ordered chain and bindings, conflict draft, restore rollback, reconnect and reload, scheduled file exports, retention, mobile, concurrent import, filtered empty state, archive bounds, S3 token removal, idle execute/schedule conflicts, coherent refresh, committed form lifecycle and stale draft discard');
 }
}finally{
 pointGate?.release.resolve();await browser?.close();await new Promise(resolve=>server.close(resolve));await flow.close();await fs.rm(root,{recursive:true,force:true});
}
