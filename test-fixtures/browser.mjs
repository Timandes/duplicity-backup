import assert from 'node:assert/strict';

export function browserSteps(page){
 const click=name=>page.getByRole('button',{name,exact:true}).click();
 const field=name=>page.getByLabel(name,{exact:true});
 const saved=async name=>{
  await click(name);
  await page.getByRole('complementary').waitFor({state:'detached'});
 };
 async function createInputs(path=''){
  await click('来源');await click('新建来源');await field('来源名称').fill('源目录');
  assert.ok(await field('来源共享').inputValue());
  await field('共享内相对路径').fill(path);await saved('保存来源');
  await click('处理器');await click('新建处理器');await field('处理器名称').fill('每周全量');
  assert.equal(await field('处理器类型').inputValue(),'duplicity');
  await saved('保存处理器');
 }
 async function createTask(name=''){
  await click('备份任务');await click('新建任务');await field('任务名称').fill(name);
  await field('来源 1').selectOption({index:1});await click('下一步');
  await field('处理器').selectOption({index:1});await click('下一步');
  await field('备份目标').selectOption({index:1});await click('下一步');await saved('保存任务');
  await page.getByRole('heading',{name:name||'备份数据',exact:true}).waitFor();
 }
 async function run(kind,count=1){
  await click('立即'+kind);await click('开始'+kind);
  await page.getByText('执行已受理，可离开页面；请在运行记录查看最终结果。',{exact:true}).waitFor();
  await page.locator('.activity').getByText('成功',{exact:true}).nth(count-1).waitFor();
 }
 return {click,field,saved,createInputs,createTask,run};
}
