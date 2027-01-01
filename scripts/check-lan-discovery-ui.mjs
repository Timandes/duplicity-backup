// Controlled browser acceptance server: real API/store/SMB probe, loopback only.
// Start with --serve; use the printed URL with the supported browser tooling.
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createGatewayApp,PREFIX} from '../backup-gateway.mjs';
import {createLanDiscovery} from '../backup-lan-discovery.mjs';

export async function startDiscoveryUiFixture(){
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-lan-ui-')),sockets=new Set();let attempts=0,requests=0;
 const smb=net.createServer(socket=>{
  sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));socket.once('data',()=>{
   const response=Buffer.alloc(132);response.writeUIntBE(128,1,3);Buffer.from('fe534d42','hex').copy(response,4);response.writeUInt16LE(64,8);response.writeUInt32LE(1,20);response.writeUInt16LE(65,68);response.writeUInt16LE(0x0210,72);
   const timer=setTimeout(()=>socket.end(response),250);socket.once('close',()=>clearTimeout(timer));
  });
 });
 await new Promise(r=>smb.listen(0,'127.0.0.1',r));const port=smb.address().port;
 const lanDiscovery=createLanDiscovery({defaults:async()=>({mode:'host',cidr:'127.0.0.1/32',gateway:'127.0.0.1',interface:'fixture',source:'configured'}),discover:async({onCandidate,signal})=>{onCandidate({host:'127.0.0.1',port,name:'验收 NAS',source:'mdns'});await delay(5000,undefined,{signal}).catch(()=>{});}});
 const app=createGatewayApp({stateDir:join(root,'state'),tempDir:join(root,'tmp'),shares:{list:async()=>[]},personalImport:false,lanDiscovery,engine:{status:async()=>({duplicity:{state:'ready',version:'duplicity fixture'},rclone:{state:'ready',version:'rclone fixture'}}),stop:async()=>{},obscure:async()=> 'fixture-obscured'}});
 const server=http.createServer((req,res)=>{
  requests++;
  if(req.method==='POST'&&req.url===PREFIX+'/api/rclone/remotes'&&attempts++===0){res.writeHead(409,{'Content-Type':'application/json'});res.end('{"error":"rclone_changed"}');return;}
  req.headers['x-trim-userid']='1000';req.headers['x-trim-isadmin']='true';req.headersDistinct['x-trim-userid']=['1000'];req.headersDistinct['x-trim-isadmin']=['true'];app(req,res);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 return {url:'http://127.0.0.1:'+server.address().port+PREFIX+'/',smbPort:port,root,get requests(){return requests;},async close(){await app.locals.workflow.close();for(const s of sockets)s.destroy();await Promise.all([new Promise(r=>server.close(r)),new Promise(r=>smb.close(r))]);await fs.rm(root,{recursive:true,force:true});}};
}
if(process.argv.includes('--serve')){
 const fixture=await startDiscoveryUiFixture();console.log(JSON.stringify({url:fixture.url,smbPort:fixture.smbPort,root:fixture.root}));
 const close=async()=>{await fixture.close();process.exit(0);};process.once('SIGINT',close);process.once('SIGTERM',close);
}
if(process.argv.includes('--check')){
 const {chromium}=await import('./browser-tools/node_modules/playwright/index.mjs');
 const assert=(await import('node:assert/strict')).default;
 const fixture=await startDiscoveryUiFixture();
 let browser;
 try{
  browser=await chromium.launch();
  const page=await browser.newPage();
  page.setDefaultTimeout(10000);
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  await page.goto(fixture.url);
  await click('备份目标');await click('导入 rclone 配置');
  await page.getByRole('tab',{name:'局域网发现'}).click();
  await page.getByLabel('扫描端口').fill(String(fixture.smbPort));
  assert.equal(await page.getByLabel('扫描网段').inputValue(),'127.0.0.1/32');
  await click('开始扫描');
  await page.getByRole('radio',{name:/验收 NAS/}).click();
  await click('停止扫描');await page.getByText('扫描已停止',{exact:true}).waitFor();
  await click('补充连接信息');
  assert.equal(await page.getByLabel('服务器地址',{exact:true}).inputValue(),'127.0.0.1');
  await page.getByLabel('Remote 名称',{exact:true}).fill('discovered');
  await click('保存 Remote');await page.getByRole('alert').filter({hasText:'配置已变化'}).waitFor();
  assert.equal(await page.getByLabel('Remote 名称',{exact:true}).inputValue(),'discovered');
  await click('保存 Remote');await page.getByRole('heading',{name:'Remote：discovered'}).waitFor();
  console.log('PASS loopback SMB discovery, cancellation, prefill and conflict retry');
 }finally{await browser?.close();await fixture.close();}
}
