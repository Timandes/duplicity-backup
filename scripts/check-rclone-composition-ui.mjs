import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

export async function checkRcloneCompositionUi({page,workflow,root}){
 await workflow.createTarget(1000,{name:'图直接目标',type:'duplicity',ext:{schemaVersion:1,location:{kind:'rclone',remote:'base_remote',path:'backup'}}});await workflow.createTarget(1000,{name:'图间接目标',type:'duplicity',ext:{schemaVersion:1,location:{kind:'rclone',remote:'crypt_remote',path:'backup'}}});
 await page.getByRole('button',{name:'备份目标',exact:true}).click();await page.getByRole('button',{name:'刷新 Remote',exact:true}).click();
 const open=page.getByRole('button',{name:'Remote 依赖图',exact:true});await open.click();
 const dialog=page.getByRole('dialog',{name:'Remote 依赖图',exact:true});await dialog.waitFor();
 assert.equal(await dialog.getByRole('button',{name:'选择 Remote base_remote',exact:true}).count(),1);
 assert.equal(await dialog.locator('path[data-from="crypt_remote"][data-to="base_remote"]').count(),1);
 await dialog.getByRole('button',{name:'选择 Remote base_remote',exact:true}).focus();await page.keyboard.press('Enter');await dialog.getByRole('heading',{name:'base_remote',exact:true}).waitFor();
 await dialog.getByText('图直接目标',{exact:true}).waitFor();await dialog.getByText('图间接目标',{exact:true}).waitFor();
 assert.equal(await dialog.getByText('crypt_remote',{exact:true}).count()>0,true);
 await dialog.getByLabel('搜索 Remote',{exact:true}).fill('combine_remote');assert.equal(await dialog.getByRole('button',{name:/选择 Remote/}).count(),1);await dialog.getByLabel('搜索 Remote',{exact:true}).fill('');
 await dialog.getByRole('button',{name:'放大依赖图',exact:true}).click();await dialog.getByRole('button',{name:'缩小依赖图',exact:true}).click();await dialog.getByRole('button',{name:'适应画布',exact:true}).click();
 await dialog.getByLabel('仅看所选关系',{exact:true}).check();await dialog.getByLabel('仅看所选关系',{exact:true}).uncheck();
 await workflow.saveRclone(1000,'graph-isolate',{create:true,fields:{type:'s3'},expectedRevision:(await workflow.rcloneRemotes()).revision});await dialog.getByRole('button',{name:'刷新图',exact:true}).click();await dialog.getByRole('button',{name:'选择 Remote graph-isolate',exact:true}).click();await dialog.getByRole('heading',{name:'graph-isolate',exact:true}).waitFor();await workflow.deleteRclone(1000,'graph-isolate',{expectedRevision:(await workflow.rcloneRemotes()).revision});await dialog.getByRole('button',{name:'刷新图',exact:true}).click();await dialog.getByText('请选择一个 Remote 查看引用关系。',{exact:true}).waitFor();await dialog.getByRole('button',{name:'选择 Remote base_remote',exact:true}).click();
 const metadata=await workflow.rcloneRemotes();assert.equal(JSON.stringify(metadata).includes('UI-REPLACEMENT'),false);assert.equal((await page.content()).includes('UI-REPLACEMENT'),false);
 await fs.mkdir('dist/validation',{recursive:true});await page.screenshot({path:'dist/validation/rclone-composition-graph-desktop.png',fullPage:true});
 await page.setViewportSize({width:320,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:'dist/validation/rclone-composition-graph-mobile.png',fullPage:true});
 await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.equal(await open.evaluate(el=>el===document.activeElement),true);await page.setViewportSize({width:1440,height:1050});
 await page.getByRole('button',{name:'base_remote',exact:true}).click();await page.getByRole('button',{name:'删除 Remote',exact:true}).click();await page.getByText('此 Remote 仍被其他 Remote 引用。请先修改引用关系。',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'确认删除 Remote',exact:true}).count(),0);await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();
 await page.getByRole('button',{name:'编辑 Remote',exact:true}).click();await page.getByLabel('服务器地址',{exact:true}).fill('graph-edited');await page.getByRole('button',{name:'保存 Remote',exact:true}).click();await page.getByText('图间接目标 · 0 个任务',{exact:true}).waitFor();await page.getByRole('button',{name:'返回编辑',exact:true}).click();await page.getByRole('button',{name:'关闭操作面板',exact:true}).click();await page.getByRole('button',{name:'放弃修改',exact:true}).click();
 console.log('PASS: dependency graph direction, shared nodes, search, zoom, focus, narrow layout and deletion protection');
}
