import {duplicity} from '../test-fixtures/entities.mjs';
import {browserSteps} from '../test-fixtures/browser.mjs';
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
 const base=[field('目标名称',false,260),field('目标类型',true),field('存储位置',true)];
 const remote=[...base,field('Remote 名称',true),field('远端路径',false,1024)];
 assert.equal(await page.getByLabel('存储位置',{exact:true}).inputValue(),'rclone');
 await fields(remote);
 await page.getByRole('button',{name:'新建或导入 Remote',exact:true}).waitFor();
 await page.getByLabel('存储位置',{exact:true}).selectOption('local');
 await fields([...base,field('目标共享',true),field('目标相对路径',false,1024)]);
 assert.equal(await page.getByLabel('目标名称',{exact:true}).getAttribute('placeholder'),'留空使用目标位置');
 await page.getByLabel('目标共享',{exact:true}).selectOption('data');await page.getByLabel('目标相对路径',{exact:true}).fill('unnamed-local');await page.getByRole('button',{name:'保存目标',exact:true}).click();
 await page.getByRole('heading',{name:'数据/unnamed-local',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑目标',exact:true}).click();await fields([...base,field('目标共享',true),field('目标相对路径',false,1024)]);await close();
 await page.getByRole('button',{name:'新建目标',exact:true}).click();await page.getByLabel('存储位置',{exact:true}).selectOption('native');
 const native=[...base,field('后端 URL',true,1024)];
 await fields([...native,field('accessKey',false,4096),field('secretKey',false,4096),field('sessionToken',false,4096)]);
 await page.getByLabel('后端 URL',{exact:true}).fill('sftp://example.test/backups');
 await fields([...native,field('username',true,4096),field('password',false,4096),field('knownHosts',true,16384)]);
 await page.getByLabel('后端 URL',{exact:true}).fill('webdavs://example.test/backups');await fields([...native,field('username',false,4096),field('password',false,4096)]);
 await page.getByLabel('后端 URL',{exact:true}).fill('s3://unnamed-ui/archive');await page.getByLabel('accessKey',{exact:true}).fill('fixture-key');await page.getByLabel('secretKey',{exact:true}).fill('fixture-value');await page.getByRole('button',{name:'保存目标',exact:true}).click();await page.getByRole('heading',{name:'s3://unnamed-ui/archive',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑目标',exact:true}).click();await fields(native);await page.getByRole('button',{name:'更换凭据',exact:true}).click();await fields([...native,field('accessKey',false,4096),field('secretKey',false,4096),field('sessionToken',false,4096),field('清除已保存的 Session Token')]);await close();
 await workflow.importRclone(1000,{config:'[unnamed]\ntype=s3',names:['unnamed'],expectedRevision:(await workflow.rcloneRemotes()).revision});await page.getByRole('button',{name:'刷新 Remote',exact:true}).click();
 await page.getByRole('button',{name:'新建目标',exact:true}).click();assert.equal(await page.getByLabel('存储位置',{exact:true}).inputValue(),'rclone');
 await fields(remote);await page.getByLabel('Remote 名称',{exact:true}).selectOption('unnamed');await page.getByRole('button',{name:'保存目标',exact:true}).click();await page.getByRole('heading',{name:'unnamed:/',exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑目标',exact:true}).click();await fields(remote);await close();
 const {click,field:input,saved}=browserSteps(page);
 await click('来源');await click('新建来源');
 await fields([field('来源名称',true,260),field('来源类型'),field('来源共享',true),field('共享内相对路径',false,1024)]);
 await input('来源名称').fill('源目录');await input('来源共享').selectOption('data');await saved('保存来源');
 const source=(await workflow.sources()).find(s=>s.name==='源目录');
 await click('处理器');await click('新建处理器');
 const options=[field('处理器名称',true,260),field('处理器类型'),field('备份方式'),field('全量周期'),field('卷大小',true),field('压缩备份数据'),field('GPG 口令加密')];
 await fields(options);await input('处理器名称').fill('每年全量');await input('GPG 口令加密').check();
 await fields([...options,field('加密口令',true,4096),field('确认口令',true,4096)]);
 await input('GPG 口令加密').uncheck();await input('全量周期').selectOption('1Y');await saved('保存处理器');
 const processor=(await workflow.processors()).find(p=>p.name==='每年全量');
 const target=(await workflow.targets()).find(t=>t.name==='s3://unnamed-ui/archive');
 assert.equal(processor.ext.fullIfOlderThan,'1Y');
 await click('备份任务');await click('新建任务');
 const bindings=[field('任务类型'),field('任务名称',false,260),field('来源 1',true),field('挂载路径 1',false,1024)];
 await fields(bindings);await input('来源 1').selectOption(source.id);await click('下一步');
 await fields([field('处理器',true)]);await input('处理器').selectOption(processor.id);await click('下一步');
 await fields([field('备份目标',true)]);await input('备份目标').selectOption(target.id);await click('下一步');
 await fields([]);await saved('保存任务');await page.getByRole('heading',{name:'备份数据',exact:true}).waitFor();
 const task=(await workflow.tasks()).find(t=>t.name==='备份数据');assert.equal(task.processorId,processor.id);
 await click('编辑任务');await fields(bindings);await page.getByRole('button',{name:'取消编辑',exact:true}).waitFor();
 await click('下一步');assert.equal(await input('处理器').inputValue(),processor.id);
 await click('下一步');assert.equal(await input('备份目标').inputValue(),target.id);await click('下一步');await saved('保存修改');
 await page.getByText('任务修改已保存，运行时将重新检查授权。',{exact:true}).waitFor();
 assert.equal((await workflow.tasks()).find(t=>t.id===task.id).generationId,task.generationId);
 const custom=await workflow.createProcessor(1000,{...duplicity({encryption:{enabled:true,credential:'UI-FIXTURE'},fullIfOlderThan:'5Y'}),name:'自定义周期'});
 await click('刷新共享与任务');await page.getByText('已刷新共享授权与任务状态。',{exact:true}).waitFor();
 await click('处理器');await click(custom.name);await click('编辑处理器');
 await fields([...options,field('加密口令',false,4096)]);assert.equal(await input('全量周期').inputValue(),'5Y');await close();
 await click('备份任务');
 await page.getByRole('button',{name:'查看恢复点',exact:true}).click();await page.getByRole('button',{name:'读取任务恢复点',exact:true}).click();await page.getByRole('button',{name:'恢复到新目录',exact:true}).click();
 await fields([field('恢复目标共享',true),field('新目录相对路径',true,1024)]);await page.getByLabel('恢复目标共享',{exact:true}).selectOption('data');await page.getByLabel('新目录相对路径',{exact:true}).fill('field-check');await page.getByRole('button',{name:'下一步',exact:true}).click();await fields([]);await close();
 console.log('PASS: every target/task form control, optional names, defaults, required marks, credentials and edit labels');
}
