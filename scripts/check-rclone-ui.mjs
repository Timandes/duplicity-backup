import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';

async function checkRemoteForm({page,workflow,root}){
 const create=async()=>page.getByRole('button',{name:'新建 Remote',exact:true}).click();
 const saved=async name=>{await page.getByRole('heading',{name:'Remote：'+name,exact:true}).waitFor();await page.getByRole('complementary').waitFor({state:'detached'});};
 const remove=async()=>{await page.getByRole('button',{name:'删除 Remote',exact:true}).click();await page.getByRole('button',{name:'确认删除 Remote',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});};
 const close=async()=>{await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();if(await page.getByRole('dialog').count())await page.getByRole('button',{name:'放弃修改',exact:true}).click();};
 await page.getByRole('button',{name:'备份目标',exact:true}).click();await create();
 assert.deepEqual(await page.getByLabel('Remote 类型',{exact:true}).locator('option').evaluateAll(options=>options.map(o=>o.value)),['smb','s3','sftp','webdav']);
 assert.equal(await page.getByLabel('Remote 类型',{exact:true}).inputValue(),'smb');
 assert.equal(await page.getByLabel('Remote 名称',{exact:true}).evaluate(el=>el.required),false);
 assert.equal(await page.getByRole('complementary').locator('details').evaluate(el=>el.open),false);
 assert.equal(await page.getByLabel('端口',{exact:true}).isVisible(),false);
 const controls=await page.getByRole('complementary').locator('input,select,textarea').evaluateAll(elements=>elements.map(el=>({label:el.getAttribute('aria-label'),required:el.required,star:!!el.closest('label').querySelector('.required-mark')})));
 assert.deepEqual(controls.map(c=>c.label),['Remote 类型','服务器地址','Remote 名称','用户名','密码','域','端口']);
 for(const c of controls)assert.equal(c.required,c.star,c.label);
 for(const [type,required,hidden] of [['sftp',['服务器地址','SSH known_hosts 主机密钥行'],['端口']],['webdav',['WebDAV HTTPS 地址'],['服务商','Bearer Token']],['s3',[],['Session Token','ACL']]]){
  await page.getByLabel('Remote 类型',{exact:true}).selectOption(type);
  for(const label of required){const field=page.getByLabel(label,{exact:true});assert.equal(await field.isVisible(),true);assert.equal(await field.evaluate(el=>el.required),true);}
  for(const label of hidden)assert.equal(await page.getByLabel(label,{exact:true}).isVisible(),false);
  const requiredLabels=await page.getByRole('complementary').locator('input[required],textarea[required]').evaluateAll(elements=>elements.map(el=>el.getAttribute('aria-label')));
  assert.deepEqual(requiredLabels,required);
 }
 await page.getByLabel('Remote 类型',{exact:true}).selectOption('sftp');await page.getByLabel('服务器地址',{exact:true}).fill('ssh-ui.example');await page.getByLabel('SSH known_hosts 主机密钥行',{exact:true}).fill('ssh-ui.example ssh-ed25519 SYNTHETIC-KEY\n');
 const [sshSave]=await Promise.all([page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/api/rclone/remotes')),page.getByRole('button',{name:'保存 Remote',exact:true}).click()]);
 assert.equal(sshSave.status(),200,'pasting a known_hosts line with its trailing newline must still save');await saved('sftp-ssh-ui-example');await remove();await create();
 await page.getByLabel('Remote 类型',{exact:true}).selectOption('smb');
 for(const width of [1440,390,320]){
  await page.setViewportSize({width,height:900});
  await page.getByText('高级选项',{exact:true}).click();await page.getByLabel('域',{exact:true}).fill('WORKGROUP');await page.getByLabel('端口',{exact:true}).fill('445');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const overflow=await page.getByRole('form',{name:'创建 rclone Remote',exact:true}).evaluate(form=>{const panel=form.closest('.panel');return panel.scrollWidth>panel.clientWidth;});assert.equal(overflow,false,'remote panel overflow at '+width);
  assert.equal(await page.getByRole('button',{name:'保存 Remote',exact:true}).isEnabled(),true);
  await page.getByText('高级选项',{exact:true}).click();
 }
 await page.setViewportSize({width:1440,height:1050});
 await page.getByLabel('服务器地址',{exact:true}).fill('ui-nas');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'smb-ui-nas');
 await page.getByLabel('Remote 名称',{exact:true}).fill('my-remote');await page.getByLabel('服务器地址',{exact:true}).fill('ui-other');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'my-remote');
 await page.getByLabel('Remote 类型',{exact:true}).selectOption('webdav');await page.getByLabel('WebDAV HTTPS 地址',{exact:true}).fill('https://ui.example.test/dav');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'my-remote');
 await page.getByLabel('Remote 名称',{exact:true}).fill('');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'');await page.getByLabel('密码',{exact:true}).fill('NAME-IGNORES-SECRET');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'webdav-ui-example-test');
 await page.getByLabel('Remote 类型',{exact:true}).selectOption('smb');await page.getByLabel('服务器地址',{exact:true}).fill('ui-nas');
 let failOnce=true;
 await page.route('**/api/rclone/remotes',async route=>{if(route.request().method()==='POST'&&failOnce){failOnce=false;await route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'cli_failed'})});}else await route.continue();});
 await page.getByLabel('密码',{exact:true}).fill('CREATE-RETRY-SECRET');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('complementary').getByRole('alert').waitFor();
 assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'smb-ui-nas');assert.equal(await page.getByLabel('密码',{exact:true}).inputValue(),'CREATE-RETRY-SECRET');
 await page.getByLabel('服务器地址',{exact:true}).fill('ui-renamed');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'smb-ui-renamed');await page.getByLabel('服务器地址',{exact:true}).fill('ui-nas');
 await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('smb-ui-nas');await page.unroute('**/api/rclone/remotes');
 await create();await page.getByLabel('服务器地址',{exact:true}).fill('ui-nas');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'smb-ui-nas-2');
 await page.getByLabel('Remote 名称',{exact:true}).fill('smb-ui-nas');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('complementary').getByRole('alert').waitFor();assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'smb-ui-nas');
 await page.getByLabel('Remote 名称',{exact:true}).fill('');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('smb-ui-nas-2');
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();assert.equal(await page.getByLabel('Remote 名称',{exact:true}).evaluate(el=>el.readOnly),true);await page.getByLabel('服务器地址',{exact:true}).fill('ui-edited');assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'smb-ui-nas-2');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('smb-ui-nas-2');await remove();
 await page.getByRole('button',{name:'smb-ui-nas',exact:true}).click();await remove();
 await create();await page.getByLabel('Remote 类型',{exact:true}).selectOption('s3');await page.getByLabel('Remote 名称',{exact:true}).fill('ui-advanced');await page.getByText('高级选项',{exact:true}).click();await page.getByLabel('Session Token',{exact:true}).fill('ADVANCED-TOKEN');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('ui-advanced');
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();assert.equal(await page.getByLabel('Session Token',{exact:true}).isVisible(),false);await page.getByLabel('区域',{exact:true}).fill('region-1');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('ui-advanced');assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/ADVANCED-TOKEN/);
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();await page.getByText('高级选项',{exact:true}).click();assert.equal(await page.getByLabel('Session Token',{exact:true}).inputValue(),'');await page.getByLabel('Session Token',{exact:true}).fill('ADVANCED-REPLACEMENT');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('ui-advanced');assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/ADVANCED-REPLACEMENT/);
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();await page.getByText('高级选项',{exact:true}).click();await page.getByLabel('清除Session Token',{exact:true}).check();await page.getByText('高级选项',{exact:true}).click();await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('ui-advanced');assert.doesNotMatch(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/ADVANCED-/);await remove();
 await create();await page.getByLabel('Remote 类型',{exact:true}).selectOption('s3');await page.getByLabel('Remote 名称',{exact:true}).fill('   ');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await saved('s3-remote');await remove();
 await create();await close();assert.equal((await workflow.rcloneRemotes()).remotes.some(r=>r.name.startsWith('smb-ui-')||r.name==='ui-advanced'||r.name==='s3-remote'),false);
 console.log('PASS: grouped Remote forms, SMB default, generated/manual/cleared names, duplicates, retries, advanced secrets and narrow layouts');
}

export async function checkRcloneUi({page,workflow,root}){
 await checkRemoteForm({page,workflow,root});
 await page.getByRole('button',{name:'备份目标',exact:true}).click();await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();
 await page.getByText('已找到个人配置',{exact:true}).waitFor();assert.equal(await page.getByLabel('标准个人配置',{exact:true}).isChecked(),true);
 const tabs=page.getByRole('tablist',{name:'配置导入方式',exact:true});
 assert.deepEqual(await tabs.getByRole('tab').allTextContents(),['粘贴文本','上传文件','个人配置','NAS 文件','局域网发现']);
 assert.equal(await tabs.getByRole('tab',{name:'个人配置',exact:true}).getAttribute('aria-selected'),'true');
 await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).click();
 for(const type of ['SMB','S3','SFTP','WebDAV','SMB'])await page.getByRole('button',{name:'插入 '+type+' 模板',exact:true}).click();
 const templateText=await page.getByLabel('导入配置文本',{exact:true}).inputValue();assert.match(templateText,/\[smb_remote_2\]/);
 assert.equal(await page.getByLabel('导入配置文本',{exact:true}).evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),'smb_remote_2');
 await page.getByRole('button',{name:'预览导入',exact:true}).click();
 for(const name of ['smb_remote','s3_remote','sftp_remote','webdav_remote','smb_remote_2'])assert.equal(await page.getByRole('checkbox',{name:'导入 '+name,exact:true}).isChecked(),true);
 await page.getByText('来源：粘贴文本',{exact:true}).waitFor();await page.getByRole('button',{name:'返回修改',exact:true}).click();
 assert.equal(await page.getByLabel('导入配置文本',{exact:true}).inputValue(),templateText);
 await tabs.getByRole('tab',{name:'NAS 文件',exact:true}).click();await page.getByLabel('NAS 配置相对路径',{exact:true}).fill('draft.conf');
 await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).click();assert.equal(await page.getByLabel('导入配置文本',{exact:true}).inputValue(),templateText);
 await page.getByLabel('导入配置文本',{exact:true}).fill('');
 await tabs.getByRole('tab',{name:'个人配置',exact:true}).focus();await page.keyboard.press('ArrowRight');assert.equal(await tabs.getByRole('tab',{name:'NAS 文件',exact:true}).getAttribute('aria-selected'),'true');
 assert.equal(await page.getByLabel('NAS 配置相对路径',{exact:true}).inputValue(),'draft.conf');
 await page.keyboard.press('Home');assert.equal(await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).getAttribute('aria-selected'),'true');
 await tabs.getByRole('tab',{name:'个人配置',exact:true}).click();
 // The panel stays narrow on desktop too; long paths must not squeeze the
 // status into a vertical column or inherit full-width text-input sizing.
 for(const width of [1440,1050,650,390,320]){
  await page.setViewportSize({width,height:900});
  const bounds=await page.getByLabel('标准个人配置',{exact:true}).evaluate(input=>{
   const row=input.closest('label'),path=row.querySelector('code'),status=row.querySelector('.rclone-source-state');
   const r=row.getBoundingClientRect(),i=input.getBoundingClientRect(),p=path.getBoundingClientRect(),s=status.getBoundingClientRect();
   return {inside:p.right<=r.right&&p.left>=i.right&&s.right<=r.right,radio:i.width,status:s.width,overflow:row.scrollWidth>row.clientWidth};
  });
  assert.ok(bounds.inside&&!bounds.overflow&&bounds.radio<=24&&bounds.status>=60,'personal config option must keep radio, path and status readable at '+width+'px');
  for(const name of ['粘贴文本','上传文件','NAS 文件','个人配置']){
   await tabs.getByRole('tab',{name,exact:true}).click();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'import must fit '+width+'px: '+name);
  }
 }
 await page.setViewportSize({width:1440,height:1050});
 let personalResponse;
 page.on('response',async response=>{if(response.url().endsWith('/api/rclone/import/preview')){const body=response.request().postDataJSON();if(body.source?.kind==='personal'){assert.deepEqual(body,{source:{kind:'personal',id:'standard'}});personalResponse=await response.json();}}});
 await page.getByRole('button',{name:'预览导入',exact:true}).click();await page.getByRole('heading',{name:'确认导入 Remote',exact:true}).waitFor();assert.equal((await page.content()).includes('PERSONAL-BROWSER-SECRET'),false);assert.ok(personalResponse.sourceToken);assert.equal(JSON.stringify(personalResponse).includes('PERSONAL-BROWSER-SECRET'),false);
 await page.getByRole('button',{name:'确认导入',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/PERSONAL-BROWSER-SECRET/);
 await fs.writeFile(join(root,'share','nas.conf'),'[nas_fixture]\ntype=s3\nsecret_access_key=NAS-BROWSER-SECRET\n');
 await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();await tabs.getByRole('tab',{name:'NAS 文件',exact:true}).click();await page.getByLabel('NAS 配置相对路径',{exact:true}).fill('nas.conf');await page.getByRole('button',{name:'预览导入',exact:true}).click();await page.getByRole('heading',{name:'确认导入 Remote',exact:true}).waitFor();assert.equal((await page.content()).includes('NAS-BROWSER-SECRET'),false);await page.getByText('来源：NAS 文件',{exact:true}).waitFor();await page.getByRole('button',{name:'返回修改',exact:true}).click();assert.equal(await page.getByLabel('NAS 配置相对路径',{exact:true}).inputValue(),'nas.conf');await page.getByRole('button',{name:'预览导入',exact:true}).click();await page.getByRole('button',{name:'确认导入',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});
 await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();await tabs.getByRole('tab',{name:'上传文件',exact:true}).click();
 const config='[managed]\ntype=s3\nendpoint=https://old.example.test\nsecret_access_key=IMPORT-SECRET\n[blocked]\ntype=local\n';
 const upload=page.getByLabel('上传 rclone 配置文件',{exact:true});
 await upload.setInputFiles({name:'too-large.conf',mimeType:'text/plain',buffer:Buffer.alloc(65537,65)});await page.getByRole('alert').filter({hasText:'64 KiB'}).waitFor();assert.equal(await page.getByRole('button',{name:'预览导入',exact:true}).isDisabled(),true);
 await upload.setInputFiles({name:'invalid.conf',mimeType:'text/plain',buffer:Buffer.from([255,254])});await page.getByRole('alert').filter({hasText:'UTF-8'}).waitFor();
 await page.evaluate(()=>{const original=File.prototype.arrayBuffer;let release;const pending=new Promise(resolve=>{release=resolve;});window.finishSlowUpload=()=>{release();File.prototype.arrayBuffer=original;};File.prototype.arrayBuffer=function(){return this.name==='slow.conf'?pending.then(()=>original.call(this)):original.call(this);};});
 await upload.setInputFiles({name:'slow.conf',mimeType:'text/plain',buffer:Buffer.from('[stale]\ntype=s3')});
 await fs.writeFile(join(root,'user.conf'),config);await upload.setInputFiles(join(root,'user.conf'));await page.getByText('user.conf',{exact:true}).waitFor();await page.evaluate(()=>window.finishSlowUpload());await upload.setInputFiles([]);await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).click();assert.equal(await page.getByLabel('导入配置文本',{exact:true}).inputValue(),'');await page.getByLabel('导入配置文本',{exact:true}).fill('[separate_draft]\ntype=s3');await tabs.getByRole('tab',{name:'上传文件',exact:true}).click();
 await page.getByRole('button',{name:'预览导入',exact:true}).click();await page.getByRole('heading',{name:'确认导入 Remote',exact:true}).waitFor();await page.getByText('来源：上传文件',{exact:true}).waitFor();await page.getByRole('button',{name:'返回修改',exact:true}).click();await page.getByText('user.conf',{exact:true}).waitFor();await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).click();assert.equal(await page.getByLabel('导入配置文本',{exact:true}).inputValue(),'[separate_draft]\ntype=s3');await tabs.getByRole('tab',{name:'上传文件',exact:true}).click();await page.getByRole('button',{name:'预览导入',exact:true}).click();
 assert.equal(await page.getByRole('checkbox',{name:'导入 managed',exact:true}).isChecked(),true);assert.equal(await page.getByRole('checkbox',{name:'导入 blocked',exact:true}).isDisabled(),true);assert.equal((await page.content()).includes('IMPORT-SECRET'),false);
 await page.getByRole('button',{name:'确认导入',exact:true}).click();await page.getByRole('heading',{name:'Remote：managed',exact:true}).waitFor();await page.getByRole('complementary').waitFor({state:'detached'});assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/IMPORT-SECRET/);
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();assert.equal(await page.getByLabel('Secret Key',{exact:true}).inputValue(),'');await page.getByLabel('区域',{exact:true}).fill('test-region');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('heading',{name:'Remote：managed',exact:true}).waitFor();await page.getByRole('complementary').waitFor({state:'detached'});assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/IMPORT-SECRET/);
 await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).click();await page.getByLabel('导入配置文本',{exact:true}).fill(config.replace('old.example','new.example'));await page.getByRole('button',{name:'预览导入',exact:true}).click();assert.equal(await page.getByRole('button',{name:'确认导入',exact:true}).isDisabled(),true);await page.getByLabel('替换同名 Remote',{exact:true}).check();await page.getByRole('button',{name:'确认导入',exact:true}).click();await page.getByRole('heading',{name:'Remote：managed',exact:true}).waitFor();await page.getByRole('complementary').waitFor({state:'detached'});assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/new.example.test/);
 await page.getByRole('button',{name:'新建目标',exact:true}).click();await page.getByLabel('目标名称',{exact:true}).fill('管理文件目标');await page.getByLabel('存储位置',{exact:true}).selectOption('rclone');assert.equal(await page.getByLabel('rclone 配置',{exact:true}).count(),0);await page.getByLabel('Remote 名称',{exact:true}).selectOption('managed');await page.getByRole('button',{name:'保存目标',exact:true}).click();await page.getByRole('heading',{name:'管理文件目标',exact:true}).waitFor();
 await page.getByRole('button',{name:'删除 Remote',exact:true}).click();await page.getByText('此 Remote 仍被备份目标引用。请先修改或删除关联目标。',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'确认删除 Remote',exact:true}).count(),0);await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();await page.getByLabel('HTTPS Endpoint',{exact:true}).fill('https://third.example.test');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('button',{name:'确认保存 Remote',exact:true}).waitFor();await page.getByRole('button',{name:'确认保存 Remote',exact:true}).click();await page.getByRole('heading',{name:'Remote：managed',exact:true}).waitFor();await page.getByRole('complementary').waitFor({state:'detached'});assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/third.example.test/);
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();await page.getByLabel('Secret Key',{exact:true}).fill('RETURN-PASSWORD');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('button',{name:'返回编辑',exact:true}).click();assert.equal(await page.getByLabel('Secret Key',{exact:true}).inputValue(),'RETURN-PASSWORD');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();
 let failOnce=true;await page.route('**/api/rclone/remotes/managed',async route=>{if(route.request().method()==='PUT'&&failOnce){failOnce=false;await route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'cli_failed'})});}else await route.continue();});
 await page.getByRole('button',{name:'确认保存 Remote',exact:true}).click();await page.getByRole('complementary').getByRole('alert').waitFor();await page.getByRole('button',{name:'确认保存 Remote',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/RETURN-PASSWORD/);await page.unroute('**/api/rclone/remotes/managed');
 await page.getByRole('button',{name:'新建 Remote',exact:true}).click();await page.getByLabel('Remote 名称',{exact:true}).fill('temporary');await page.getByLabel('Remote 类型',{exact:true}).selectOption('smb');await page.getByLabel('服务器地址',{exact:true}).fill('backup.example');await page.getByLabel('密码',{exact:true}).fill('UI-PLAIN-PASSWORD');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('heading',{name:'Remote：temporary',exact:true}).waitFor();assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/TEST-OBSCURE-UI-PLAIN-PASSWORD/);assert.equal((await page.content()).includes('UI-PLAIN-PASSWORD'),false);await page.getByRole('button',{name:'删除 Remote',exact:true}).click();await page.getByRole('button',{name:'确认删除 Remote',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});assert.equal((await workflow.rcloneRemotes()).remotes.some(r=>r.name==='temporary'),false);
 let releaseDiscovery;const discoveryGate=new Promise(resolve=>{releaseDiscovery=resolve;});
 const delayedDiscovery=async route=>{await discoveryGate;await route.continue();};await page.route('**/api/rclone/personal',delayedDiscovery);
 await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).click();const discovered=page.waitForResponse(response=>response.url().endsWith('/api/rclone/personal'));releaseDiscovery();await discovered;
 assert.equal(await tabs.getByRole('tab',{name:'粘贴文本',exact:true}).getAttribute('aria-selected'),'true');await tabs.getByRole('tab',{name:'个人配置',exact:true}).click();await page.getByText('已找到个人配置',{exact:true}).waitFor();await page.getByRole('button',{name:'取消',exact:true}).click();await page.unroute('**/api/rclone/personal',delayedDiscovery);
 console.log('PASS: five import tabs, templates, independent drafts, source preview/back, upload limits/races, late discovery, persistence, conflicts, redaction, remote editing, references and removal');
}

export async function checkCompositeImports({page,workflow,root}){
 await page.getByRole('button',{name:'备份目标',exact:true}).click();await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();
 await page.getByRole('tab',{name:'粘贴文本',exact:true}).click();await page.getByLabel('导入配置文本',{exact:true}).fill('[base_remote]\ntype=smb\nhost=ui-base\n');
 for(const type of ['CRYPT','ALIAS','UNION','COMBINE'])await page.getByRole('button',{name:'插入 '+type+' 模板',exact:true}).click();
 await page.getByRole('button',{name:'预览导入',exact:true}).click();
 for(const name of ['crypt_remote','alias_remote','union_remote','combine_remote'])await page.getByRole('checkbox',{name:'导入 '+name,exact:true}).uncheck();
 await page.getByRole('checkbox',{name:'导入 base_remote',exact:true}).uncheck();
 await page.getByRole('checkbox',{name:'导入 crypt_remote',exact:true}).check();assert.equal(await page.getByRole('checkbox',{name:'导入 base_remote',exact:true}).isChecked(),true);assert.equal(await page.getByRole('checkbox',{name:'导入 base_remote',exact:true}).isDisabled(),true);
 for(const name of ['alias_remote','union_remote','combine_remote'])await page.getByRole('checkbox',{name:'导入 '+name,exact:true}).check();
 await page.getByText('已选择 5 个 Remote',{exact:true}).waitFor();await page.getByRole('button',{name:'确认导入',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});
 await page.getByRole('button',{name:'crypt_remote',exact:true}).click();await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();
 assert.equal(await page.getByLabel('Remote 类型',{exact:true}).isDisabled(),true);await page.getByLabel('加密密码',{exact:true}).fill('UI-CRYPT');await page.getByLabel('加密盐密码',{exact:true}).fill('UI-SALT');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();assert.equal(await page.getByLabel('加密密码',{exact:true}).inputValue(),'');assert.equal(await page.getByLabel('加密密码',{exact:true}).evaluate(el=>el.required),false);
 await page.getByLabel('文件名加密',{exact:true}).fill('standard');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});
 assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/TEST-OBSCURE-UI-CRYPT/);assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/TEST-OBSCURE-UI-SALT/);
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();await page.getByLabel('清除加密密码',{exact:true}).check();assert.equal(await page.getByLabel('加密密码',{exact:true}).evaluate(el=>el.required),true);await page.getByLabel('加密密码',{exact:true}).fill('UI-REPLACEMENT');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByRole('complementary').waitFor({state:'detached'});
 assert.equal((await page.content()).includes('UI-REPLACEMENT'),false);assert.equal((await workflow.rcloneRemotes()).remotes.find(r=>r.name==='crypt_remote').ready,true);
 console.log('PASS: composite templates, explicit dependency selection and crypt secret editing through original sidebar');
}
