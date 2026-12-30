import assert from 'node:assert/strict';

export async function checkRcloneImportEdges(page){
 await page.getByRole('button',{name:'备份目标',exact:true}).click();const failures=[];
 async function check(name,run){
  await page.getByRole('button',{name:'导入 rclone 配置',exact:true}).click();
  try{await run();}catch(error){failures.push(new Error(name+': '+error.message));}
  finally{await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();const discard=page.getByRole('button',{name:'放弃修改',exact:true});if(await discard.count())await discard.click();}
 }
 await check('oversized paste preserves every character',async()=>{
  await page.getByRole('tab',{name:'粘贴文本',exact:true}).click();
  const prefix='[oversized]\ntype=s3\n#',tail='secret_access_key=EXAMPLE',text=prefix+'x'.repeat(65537-prefix.length-tail.length-1)+'\n'+tail;
  const area=page.getByLabel('导入配置文本',{exact:true});await area.focus();await page.keyboard.insertText(text);
  assert.equal((await area.inputValue()).length,text.length,'browser must not truncate the paste');assert.ok((await area.inputValue()).endsWith(tail));
  await page.getByRole('button',{name:'预览导入',exact:true}).click();await page.getByRole('alert').filter({hasText:'64 KiB'}).waitFor({timeout:1000});assert.equal(await page.getByRole('heading',{name:'确认导入 Remote',exact:true}).count(),0);
 });
 await check('preview errors stay with the failed source',async()=>{
  await page.getByRole('tab',{name:'粘贴文本',exact:true}).click();await page.getByLabel('导入配置文本',{exact:true}).fill('invalid configuration');await page.getByRole('button',{name:'预览导入',exact:true}).click();await page.getByRole('alert').filter({hasText:'rclone 配置不受支持'}).waitFor();
  await page.getByRole('tab',{name:'个人配置',exact:true}).click();await page.getByText('已找到个人配置',{exact:true}).waitFor();assert.equal(await page.getByRole('alert').count(),0);
  await page.getByRole('tab',{name:'粘贴文本',exact:true}).click();await page.getByLabel('导入配置文本',{exact:true}).fill('[corrected]\ntype=s3');assert.equal(await page.getByRole('alert').count(),0);
 });
 for(const [name,buffer] of [['empty.conf',Buffer.alloc(0)],['bom.conf',Buffer.from([239,187,191])]])await check(name+' reports missing content',async()=>{
  await page.getByRole('tab',{name:'上传文件',exact:true}).click();await page.getByLabel('上传 rclone 配置文件',{exact:true}).setInputFiles({name,mimeType:'text/plain',buffer});await page.getByRole('alert').filter({hasText:'为空'}).waitFor({timeout:1000});assert.equal(await page.getByRole('button',{name:'预览导入',exact:true}).isDisabled(),true);assert.equal(await page.getByText('字节 · 已选择，可预览',{exact:false}).count(),0);
 });
 if(failures.length)throw new AggregateError(failures,'rclone import boundary regressions');
 console.log('PASS: oversized paste without truncation, source-local errors and empty/BOM upload feedback');
}
