import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';import http from 'node:http';
import {chromium} from './browser-tools/node_modules/playwright/index.mjs';import {createGatewayApp,PREFIX} from '../backup-gateway.mjs';import {entity,duplicity,taskBody} from '../test-fixtures/entities.mjs';
const root=await fs.mkdtemp(join(os.tmpdir(),'db-plan-ui-'));let calls=0,browser;
const shares={resolve:async()=>({id:'share',path:root,label:'数据',readable:true,writable:true}),list:async()=>[{id:'share',path:root,label:'数据',readable:true,writable:true}],authorize:async()=>true};
const engine={status:async()=>({duplicity:{state:'ready',version:'duplicity 3.2.2'},rclone:{state:'missing'}}),stop:async()=>{},run:async()=>{calls++;throw Error('preview must never execute');}};
const app=createGatewayApp({stateDir:join(root,'state'),tempDir:join(root,'temporary'),shares,engine,personalImport:false}),flow=app.locals.workflow;
const server=http.createServer((req,res)=>{for(const [key,value] of [['x-trim-userid','1000'],['x-trim-isadmin','true']]){req.headers[key]=value;req.headersDistinct[key]=[value];}app(req,res);});
try{
 const source=await flow.createSource(1000,entity('directory',{shareId:'share',path:'original'}));
 const processor=await flow.createProcessor(1000,duplicity({encryption:{enabled:true,credential:'SECRET_GPG'},fullIfOlderThan:'1Y'}));
 const target=await flow.createTarget(1000,entity('duplicity',{location:{kind:'native',url:'s3://bucket/archive',credentials:{secretKey:'SECRET_AWS'}}}));
 const body=taskBody(source.id,processor.id,target.id,{name:'直接备份示例'}),task=await flow.createTask(1000,body);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch();const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port+PREFIX+'/');await page.getByRole('button',{name:'查看执行计划',exact:true}).click();
 await page.getByText('直接读取原目录并写入备份仓库',{exact:true}).waitFor();await page.getByText('命令与资源详情',{exact:true}).click();
 const text=await page.locator('.panel').innerText();assert.match(text,/--full-if-older-than/);assert.match(text,/1Y/);assert.match(text,/\$SOURCE_ORIGINAL/);assert.doesNotMatch(text,/SECRET_GPG|SECRET_AWS|secretKey|credential/);assert.equal(calls,0);
 await fs.mkdir('dist/validation',{recursive:true});await page.screenshot({path:'dist/validation/direct-execution-plan.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});assert.ok(await page.getByText('直接读取原目录并写入备份仓库',{exact:true}).isVisible());await page.screenshot({path:'dist/validation/direct-execution-plan-mobile.png',fullPage:true});
 await flow.updateTask(1000,task.id,{...body,expectedRevision:task.revision,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:'one'},{sourceId:source.id,mountPath:'two'}]}});
 await page.reload();await page.getByRole('button',{name:'查看执行计划',exact:true}).click();await page.locator('.panel [role="alert"]').waitFor();assert.match(await page.locator('.panel').innerText(),/不会复制来源或创建中间产物/);
 assert.equal(calls,0);assert.deepEqual(errors,[]);console.log('PASS desktop/mobile execution plan, frozen parameters, redaction, unsupported composition and no CLI execution');
}finally{await browser?.close();await flow.close();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});}
