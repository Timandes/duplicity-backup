import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import http from 'node:http';
import {chromium} from './browser-tools/node_modules/playwright/index.mjs';
import {createStore} from '../backup-store.mjs';
import {createWorkflow} from '../backup-workflow.mjs';
import {createGatewayApp,PREFIX} from '../backup-gateway.mjs';
import {createOpenWrt,openWrtDigest} from '../backup-openwrt.mjs';
import {captureConfiguration} from '../backup-openwrt-uci.mjs';
import {entity,duplicity,taskBody} from '../test-fixtures/entities.mjs';
const root=await fs.mkdtemp(join(tmpdir(),'openwrt-ui-')),store=createStore({stateDir:join(root,'state')});
const point='20270102T010000Z',type='openwrt-dns-static',base="config dhcp 'lan'\n option ignore '1'\n";
let text=base+"config domain\n option name 'old.home'\n option ip '192.168.1.2'\n",writes=0;
const packageBytes=JSON.stringify(captureConfiguration(base,type));
const openwrt=createOpenWrt({execute:async request=>{
 if(request.operation==='snapshot')return {text,digest:openWrtDigest(text),running:false,enabled:false,fingerprint:'SHA256:test'};
 assert.equal(request.expected,openWrtDigest(text));text=request.candidate;writes++;return {applied:true,running:false};
}});
const engine={status:async()=>({duplicity:{state:'ready'},rclone:{state:'missing'}}),stop:async()=>{},run:async args=>{
 if(args.operation==='points')return [{id:point,time:'2027-01-02T01:00:00.000Z',type:'full'}];
 if(args.operation==='restore'){await fs.mkdir(args.destination);await fs.writeFile(join(args.destination,type+'.json'),packageBytes);}
 return {completed:true};
}};
const flow=createWorkflow({store,engine,openwrt,shares:{list:async()=>[]},tempDir:join(root,'tmp')});
const app=createGatewayApp({workflow:flow}),server=http.createServer((req,res)=>{
 for(const [key,value]of [['x-trim-userid','1000'],['x-trim-isadmin','true']]){req.headers[key]=value;req.headersDistinct[key]=[value];}app(req,res);
});
let browser;
try{
 await new Promise((resolve,reject)=>server.on('error',reject).listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch();const page=await browser.newPage({viewport:{width:1440,height:1080}});page.setDefaultTimeout(7000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const click=name=>page.getByRole('button',{name,exact:true}).click(),field=name=>page.getByLabel(name,{exact:true});
 const closeSaved=async name=>{await click(name);await page.locator('.panel').waitFor({state:'hidden'});};
 const url='http://127.0.0.1:'+server.address().port+PREFIX+'/';await page.goto(url);
 for(const [category,label]of [['openwrt-dhcp-static','OpenWrt DHCP静态绑定（SSH）'],[type,'OpenWrt DNS静态解析（SSH）']]){
  await click('来源');await click('新建来源');await field('来源类型').selectOption(category);
  assert.equal(await field('SSH端口').inputValue(),'22');assert.equal(await field('SSH用户名').inputValue(),'root');
  if(category==='openwrt-dhcp-static'){
   await field('SSH认证方式').selectOption('private-key');assert.equal(await field('SSH密码').count(),0);
   assert.equal(await field('SSH私钥').evaluate(input=>input.required),true);await field('SSH认证方式').selectOption('password');
  }
  await field('SSH主机').fill('router.test');await field('SSH密码').fill('UI-SSH-SECRET');
  assert.equal(await page.locator('.panel form').evaluate(form=>form.checkValidity()),false);
  await field('SSH主机密钥').fill('router.test ssh-ed25519 AAAA');await closeSaved('保存来源');
  assert.ok((await flow.sources()).some(s=>s.type===category));
  await click('测试连接');await page.getByText('SSH连接读取成功',{exact:true}).waitFor();assert.equal(writes,0);await click('关闭');
  await click('编辑来源');assert.equal(await field('SSH密码').count(),0);assert.doesNotMatch(await page.locator('.panel').innerText(),/UI-SSH-SECRET/);await click('取消');
  await click('备份目标');await click('新建目标');await field('目标类型').selectOption(category);
  await field('目标名称').fill(label+'目标');await field('SSH主机').fill('router.test');await field('SSH密码').fill('UI-SSH-SECRET');await field('SSH主机密钥').fill('router.test ssh-ed25519 AAAA');await closeSaved('保存目标');
 }
 const source=(await flow.sources()).find(s=>s.type===type),processor=await flow.createProcessor(1000,duplicity());
 const file=await store.createSource(entity('file',{input:{kind:'shared-file',shareId:'fixture',path:'sample.txt'}},'测试文件来源'));
 const repository=await flow.createTarget(1000,entity('duplicity',{location:{kind:'native',url:'webdavs://archive.test/backups',credentials:{}}}));
 await page.reload();await click('备份任务');await click('新建任务');await field('任务名称').fill('DNS配置备份');
 await field('来源 1').selectOption(file.id);await field('挂载路径 1').fill('old-mount');await click('添加来源');
 assert.equal(await field('来源 1').locator('option[value="'+source.id+'"]').evaluate(option=>option.disabled),true);await click('移除来源 2');
 await field('来源 1').selectOption(source.id);
 await click('下一步');await field('处理器').selectOption(processor.id);await click('下一步');await field('备份目标').selectOption(repository.id);await click('下一步');await closeSaved('保存任务');
 const backup=(await flow.tasks()).find(t=>t.name==='DNS配置备份');assert.ok(backup);
 await click('恢复点与恢复');await click('读取恢复点');
 await page.getByRole('button',{name:'恢复…',exact:true}).click();
 await field('恢复方式').selectOption(type);await field('OpenWrt恢复目标').selectOption((await flow.targets()).find(t=>t.type===type).id);
 await click('下一步');await closeSaved('创建恢复任务');assert.equal(writes,0);
 assert.equal(await page.getByRole('button',{name:'定时设置',exact:true}).count(),0);
 await click('执行设置');assert.equal(await page.locator('option[value="replace"]').evaluate(option=>option.disabled),true);await click('取消');
 await click('立即恢复');await click('预检恢复');
 await page.getByText('将用备份中的 0 条记录替换目标 1 条记录',{exact:true}).waitFor();
 const confirmation=page.locator('.panel .summary').filter({hasText:'固定恢复点'});
 await confirmation.getByText('OpenWrt DNS静态解析（SSH）',{exact:true}).waitFor();await confirmation.getByText(point,{exact:true}).waitFor();
 await page.getByText('将清空本类别全部记录。',{exact:true}).waitFor();assert.equal(writes,0);
 await fs.mkdir(join('dist','validation'),{recursive:true});await page.screenshot({path:join('dist','validation','openwrt-empty-confirmation.png'),fullPage:true});
 await click('确认替换并恢复');await page.locator('.panel').waitFor({state:'hidden'});
 for(let i=0;i<100&&writes===0;i++)await new Promise(r=>setTimeout(r,20));assert.equal(writes,1);assert.equal(text,base);
 assert.deepEqual(errors,[]);await fs.mkdir(join('dist','validation'),{recursive:true});await page.screenshot({path:join('dist','validation','openwrt-restored.png'),fullPage:true});
 console.log('OpenWrt UI acceptance passed: both source/target forms, required fields, secret retention, read-only tests and confirmed empty-category restore.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));await flow.close();await fs.rm(root,{recursive:true,force:true});}
