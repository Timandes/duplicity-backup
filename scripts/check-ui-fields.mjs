import assert from 'node:assert/strict';

// Every control in each form state is listed, so new fields need an explicit review.
export async function checkUiFields({page,workflow}) {
 const field=(label,required=false,maxLength=null)=>({label,required,maxLength});
 async function fields(expected) {
  const actual=await page.getByRole('complementary').locator('input,select,textarea').evaluateAll(elements=>elements.map(el=>({
   label:el.getAttribute('aria-label')??el.closest('label')?.textContent.trim(),required:el.required,
   maxLength:el.hasAttribute('maxlength')?Number(el.getAttribute('maxlength')):null,
   star:!!el.closest('label')?.querySelector('.required-mark[aria-hidden="true"]'),
  })));
  assert.deepEqual(actual.map(({star,...rest})=>rest),expected);
  for(const control of actual)assert.equal(control.star,control.required,control.label+' required mark');
 }
 async function close(){await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();if(await page.getByRole('dialog',{name:'放弃未保存的修改？'}).count())await page.getByRole('button',{name:'放弃修改',exact:true}).click();}
 await page.getByRole('button',{name:'备份目标',exact:true}).click();await page.getByRole('button',{name:'新建目标',exact:true}).click();
 const base=[field('目标名称',false,260),field('目标类型',true)];
 const remote=[...base,field('Remote 名称',true),field('远端路径',false,1024)];
 assert.equal(await page.getByLabel('目标类型',{exact:true}).inputValue(),'rclone');
 await fields(remote);
 await page.getByRole('button',{name:'新建或导入 Remote',exact:true}).waitFor();
 await page.getByLabel('目标类型',{exact:true}).selectOption('local');
 await fields([...base,field('目标共享',true),field('目标相对路径',false,1024)]);
 assert.equal(await page.getByLabel('目标名称',{exact:true}).getAttribute('placeholder'),'留空使用目标位置');
 await page.getByLabel('目标共享',{exact:true}).selectOption('data');await page.getByLabel('目标相对路径',{exact:true}).fill('unnamed-local');await page.getByRole('button',{name:'保存目标',exact:true}).click();
 await page.getByRole('heading',{name:'数据/unnamed-local',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑目标',exact:true}).click();await fields([...base,field('目标共享',true),field('目标相对路径',false,1024)]);await close();
 await page.getByRole('button',{name:'新建目标',exact:true}).click();await page.getByLabel('目标类型',{exact:true}).selectOption('native');
 const native=[...base,field('后端 URL',true,1024)];
 await fields([...native,field('accessKey',false,4096),field('secretKey',false,4096),field('sessionToken',false,4096)]);
 await page.getByLabel('后端 URL',{exact:true}).fill('sftp://example.test/backups');
 await fields([...native,field('username',true,4096),field('password',false,4096),field('knownHosts',true,16384)]);
 await page.getByLabel('后端 URL',{exact:true}).fill('webdavs://example.test/backups');await fields([...native,field('username',false,4096),field('password',false,4096)]);
 await page.getByLabel('后端 URL',{exact:true}).fill('s3://unnamed-ui/archive');await page.getByRole('button',{name:'保存目标',exact:true}).click();await page.getByRole('heading',{name:'s3://unnamed-ui/archive',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑目标',exact:true}).click();await fields(native);await page.getByRole('button',{name:'更换凭据',exact:true}).click();await fields([...native,field('accessKey',false,4096),field('secretKey',false,4096),field('sessionToken',false,4096)]);await close();
 await workflow.importRclone(1000,{config:'[unnamed]\ntype=s3',names:['unnamed'],expectedRevision:(await workflow.rcloneRemotes()).revision});await page.getByRole('button',{name:'刷新 Remote',exact:true}).click();
 await page.getByRole('button',{name:'新建目标',exact:true}).click();assert.equal(await page.getByLabel('目标类型',{exact:true}).inputValue(),'rclone');
 await fields(remote);await page.getByLabel('Remote 名称',{exact:true}).selectOption('unnamed');await page.getByRole('button',{name:'保存目标',exact:true}).click();await page.getByRole('heading',{name:'unnamed:/',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑目标',exact:true}).click();await fields(remote);await close();
 await page.getByRole('button',{name:'备份任务',exact:true}).click();await page.getByRole('button',{name:'新建任务',exact:true}).click();
 await fields([field('来源共享',true),field('任务名称',false,260),field('共享内相对路径',false,1024)]);await page.getByLabel('来源共享',{exact:true}).selectOption('data');await page.getByRole('button',{name:'下一步',exact:true}).click();
 const options=[field('备份目标',true),field('GPG 口令加密'),field('压缩备份数据'),field('卷大小',true),field('全量周期',true)];
 await fields(options);await page.getByText('高级备份选项',{exact:true}).click();await page.getByLabel('备份目标',{exact:true}).selectOption({label:'s3://unnamed-ui/archive'});await page.getByLabel('GPG 口令加密',{exact:true}).check();await fields([...options.slice(0,2),field('加密口令',true,4096),...options.slice(2)]);await page.getByLabel('GPG 口令加密',{exact:true}).uncheck();await page.getByLabel('全量周期',{exact:true}).selectOption('1Y');await page.getByRole('button',{name:'下一步',exact:true}).click();await fields([]);await page.getByRole('complementary').getByText('备份数据',{exact:true}).waitFor();await page.getByRole('button',{name:'保存任务',exact:true}).click();await page.getByRole('heading',{name:'备份数据',exact:true}).waitFor();
 const task=(await workflow.tasks()).find(t=>t.name==='备份数据');assert.equal(task.options.fullIfOlderThan,'1Y');
 await page.getByRole('button',{name:'编辑任务',exact:true}).click();await page.getByRole('button',{name:'取消编辑',exact:true}).waitFor();await page.getByRole('button',{name:'下一步',exact:true}).click();assert.equal(await page.getByLabel('全量周期',{exact:true}).inputValue(),'1Y');await page.getByRole('button',{name:'下一步',exact:true}).click();await page.getByRole('button',{name:'保存修改',exact:true}).click();await page.getByText('任务修改已保存，运行时将重新检查授权。',{exact:true}).waitFor();
 assert.equal((await workflow.tasks()).find(t=>t.id===task.id).generationId,task.generationId);
 const custom=await workflow.createTask(1000,{name:'自定义周期',shareId:'data',source:'',targetId:task.targetId,options:{encryption:true,passphrase:'UI-FIXTURE',fullIfOlderThan:'5Y'}});
 await page.getByRole('button',{name:'刷新共享与任务',exact:true}).click();await page.getByRole('button',{name:custom.name,exact:true}).click();await page.getByRole('button',{name:'编辑任务',exact:true}).click();await page.getByRole('button',{name:'下一步',exact:true}).click();
 await fields([...options.slice(0,2),field('加密口令',false,4096),...options.slice(2)]);assert.equal(await page.getByLabel('全量周期',{exact:true}).inputValue(),'5Y');await close();
 await page.getByRole('button',{name:'查看恢复点',exact:true}).click();await page.getByRole('button',{name:'读取任务恢复点',exact:true}).click();await page.getByRole('button',{name:'恢复到新目录',exact:true}).click();
 await fields([field('恢复目标共享',true),field('新目录相对路径',true,1024)]);await page.getByLabel('恢复目标共享',{exact:true}).selectOption('data');await page.getByLabel('新目录相对路径',{exact:true}).fill('field-check');await page.getByRole('button',{name:'下一步',exact:true}).click();await fields([]);await close();
 console.log('PASS: every target/task form control, optional names, defaults, required marks, credentials and edit labels');
}
