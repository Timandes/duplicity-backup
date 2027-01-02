import express from 'express';
import {pipeline} from 'node:stream/promises';
import {keys,fail,relativePath} from './backup-model.mjs';
import {packageLimit} from './backup-config-package.mjs';
import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {createStore} from './backup-store.mjs';
import {createEngine} from './backup-engine.mjs';
import {createWorkflow} from './backup-workflow.mjs';
import {createShareProvider} from './backup-shares.mjs';
export const PREFIX='/app/duplicity-backup';
export function createGatewayApp({stateDir,tempDir,shares=createShareProvider(),engine,store,cliPath,personalImport=true,rcloneSources,lanDiscovery,lanNetwork,dist=fileURLToPath(new URL('./dist-fnos',import.meta.url)),workflow}={}){
 const app=express();app.disable('x-powered-by');app.enable('case sensitive routing');app.enable('strict routing');
 const key=randomBytes(32),single=(req,name)=>req.headersDistinct?.[name]?.length===1?req.headersDistinct[name][0]:undefined;
 const csrf=req=>createHmac('sha256',key).update(single(req,'x-trim-userid')).digest();
 app.use(PREFIX,(req,res,next)=>{
  res.set('Cache-Control','no-store');const uid=single(req,'x-trim-userid'),admin=single(req,'x-trim-isadmin');
  if(!/^(0|[1-9]\d{0,9})$/.test(uid??'')||Number(uid)>0xfffffffe||!['true','false'].includes(admin))return res.status(401).json({error:'invalid_gateway_identity'});
  if(admin!=='true')return res.status(403).json({error:'administrator_required'});req.uid=Number(uid);next();
 });
 const api=workflow??createWorkflow({store:store??createStore({stateDir}),engine:engine??createEngine({cliPath,workDir:join(stateDir,'engine')}),shares,tempDir,personalImport,rcloneSources,lanDiscovery,lanNetwork});app.locals.workflow=api;
 app.get(PREFIX,(_req,res)=>res.redirect(308,PREFIX+'/'));
 app.get(PREFIX+'/api/status',async(req,res,next)=>{try{res.set('X-DB-CSRF',csrf(req).toString('hex'));res.json(await api.status());}catch(e){next(e);}});
 app.use(PREFIX+'/api',(req,res,next)=>{
  if(req.method==='GET')return next();const origin=single(req,'origin'),token=single(req,'x-db-csrf'),host=single(req,'host');
  // fnOS forwards Host using nginx $host, which removes the management port.
  // The user/process CSRF token proves access to this gateway's status response;
  // retain hostname validation and reject explicit cross-site Fetch Metadata.
  let valid=false;try{const o=new URL(origin),proxy=new URL('http://'+host);valid=['http:','https:'].includes(o.protocol)&&o.origin===origin&&proxy.host===host&&o.hostname===proxy.hostname&&(!proxy.port||o.host===host);}catch{}
  if(req.headersDistinct?.['sec-fetch-site']&&single(req,'sec-fetch-site')!=='same-origin')valid=false;
  if(!valid||typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)||!timingSafeEqual(Buffer.from(token,'hex'),csrf(req)))return res.status(403).json({error:'same_origin_required'});next();
 });
 app.use(PREFIX+'/api',(req,_res,next)=>{
  const unbound=req.method==='GET'&&!req.headersDistinct['x-db-instance'];
  req.api=unbound?api:api.forInstance(single(req,'x-db-instance'));
  next();
 });
 let uploading=false;
 app.post(PREFIX+'/api/config/import/upload',async(req,res)=>{
  if(single(req,'content-type')?.toLowerCase()!=='application/octet-stream'||req.headersDistinct['content-encoding'])fail('invalid_package',415);
  if(Number(single(req,'content-length'))>packageLimit)fail('size_limit',413);
  if(uploading)fail('operation_busy',409);
  uploading=true;
  try{
   const chunks=[];let size=0;
   for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length;
    if(size>packageLimit){res.set('Connection','close');fail('size_limit',413);}
    chunks.push(chunk);
   }
   res.json(await req.api.uploadConfig(req.uid,Buffer.concat(chunks,size)));
  }finally{uploading=false;}
 });
 app.use(PREFIX+'/api',express.json({limit:'128kb',strict:true}));
 const action=fn=>async(req,res,next)=>{const controller=new AbortController();const cancel=()=>controller.abort();res.once('close',cancel);req.operationSignal=controller.signal;try{const result=await fn(req);if(!controller.signal.aborted)res.json(result);}catch(e){if(!controller.signal.aborted)next(e);}finally{res.removeListener('close',cancel);}};
 for(const [path,fn] of [['shares',r=>r.api.listShares(r.uid)],['tasks/:id/generations',r=>r.api.generations(r.params.id)],['tasks/:id/runs',r=>r.api.runs(r.params.id)]])app.get(PREFIX+'/api/'+path,action(fn));
 for(const [path,entity] of [['sources','Source'],['processors','Processor'],['targets','Target'],['tasks','Task']]){
  const route=PREFIX+'/api/'+path;
  app.get(route,action(r=>r.api[path]()));
  app.post(route,action(r=>r.api['create'+entity](r.uid,r.body)));
  app.put(route+'/:id',action(r=>r.api['update'+entity](r.uid,r.params.id,r.body)));
  app.delete(route+'/:id',action(r=>r.api['delete'+entity](r.uid,r.params.id,r.body)));
 }
 app.post(PREFIX+'/api/tasks/:id/execution-plan',action(r=>r.api.previewExecution(r.uid,r.params.id,r.body)));
 app.post(PREFIX+'/api/config/import/preview',action(r=>r.api.previewConfig(r.uid,r.body)));
 app.post(PREFIX+'/api/config/import/apply',action(r=>r.api.applyConfig(r.uid,r.body)));
 app.get(PREFIX+'/api/config/import/status',action(r=>api.configImportStatus(r.uid)));
 app.post(PREFIX+'/api/download',async(req,res)=>{
  keys(req.body,['token'],'download_not_found');
  const {file,fileName,size}=await req.api.readDownload(req.uid,req.body.token);
  try{
   if(relativePath(fileName,{empty:false}).includes('/'))fail('invalid_path');
   const encoded=encodeURIComponent(fileName).replace(/[!'()*]/g,ch=>'%'+ch.charCodeAt(0).toString(16).toUpperCase());
   res.set({'Content-Disposition':`attachment; filename="backup.bin"; filename*=UTF-8''${encoded}`,
    'Content-Length':String(size),'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff'});
   await pipeline(file.createReadStream({autoClose:false}),res);
  }catch(error){
   if(res.headersSent||res.destroyed)res.destroy();
   else throw error;
  }finally{await file.close();}
 });
 app.post(PREFIX+'/api/targets/:id/test',action(r=>r.api.testTarget(r.uid,r.params.id,r.body,r.operationSignal)));
 app.post(PREFIX+'/api/sources/:id/test',action(r=>r.api.testSource(r.uid,r.params.id,r.body,r.operationSignal)));
 app.post(PREFIX+'/api/tasks/:id/openwrt-preview',action(r=>r.api.previewOpenWrtRestore(r.uid,r.params.id,r.body,r.operationSignal)));
 app.get(PREFIX+'/api/rclone/remotes',action(r=>r.api.rcloneRemotes()));
 app.get(PREFIX+'/api/rclone/discovery/defaults',action(r=>r.api.discoveryDefaults()));
 app.get(PREFIX+'/api/rclone/discovery',action(r=>r.api.discoveryCurrent()));
 app.post(PREFIX+'/api/rclone/discovery',action(r=>r.api.startDiscovery(r.uid,r.body)));
 app.post(PREFIX+'/api/rclone/discovery/stop',action(r=>r.api.stopDiscovery(r.uid,r.body)));
 app.post(PREFIX+'/api/rclone/remotes/:name/directories',action(r=>r.api.browseRclone(r.uid,r.params.name,r.body,r.operationSignal)));
 app.post(PREFIX+'/api/rclone/remotes/:name/test',action(r=>r.api.testRclone(r.uid,r.params.name,r.body,r.operationSignal)));
 app.get(PREFIX+'/api/rclone/personal',action(r=>r.api.personalRclone(r.uid)));
 app.post(PREFIX+'/api/rclone/import/preview',action(r=>r.api.previewRclone(r.uid,r.body)));
 app.post(PREFIX+'/api/rclone/import',action(r=>r.api.importRclone(r.uid,r.body)));
 app.post(PREFIX+'/api/rclone/remotes',action(r=>{const {name,...body}=r.body;return r.api.saveRclone(r.uid,name,{...body,create:true});}));
 app.put(PREFIX+'/api/rclone/remotes/:name',action(r=>r.api.saveRclone(r.uid,r.params.name,r.body)));
 app.delete(PREFIX+'/api/rclone/remotes/:name',action(r=>r.api.deleteRclone(r.uid,r.params.name,r.body)));
 app.get(PREFIX+'/api/settings',action(r=>r.api.settings()));
 app.put(PREFIX+'/api/settings',action(r=>r.api.saveSettings(r.uid,r.body)));
 app.get(PREFIX+'/api/scheduling',action(r=>r.api.scheduling()));
 app.post(PREFIX+'/api/schedule/preview',action(r=>r.api.previewSchedule(r.uid,r.body)));
 app.put(PREFIX+'/api/tasks/:id/settings',action(r=>r.api.saveTaskSettings(r.uid,r.params.id,r.body)));
 app.put(PREFIX+'/api/tasks/:id/schedule',action(r=>r.api.saveSchedule(r.uid,r.params.id,r.body)));
 app.post(PREFIX+'/api/tasks/:id/retention/preview',action(r=>r.api.previewRetention(r.uid,r.params.id,r.body,r.operationSignal)));
 app.post(PREFIX+'/api/tasks/:id/retention/clean',action(r=>r.api.cleanRetention(r.uid,r.params.id,r.body,r.operationSignal)));
 app.post(PREFIX+'/api/tasks/:id/execute',action(r=>r.api.submit(r.uid,r.params.id,r.body)));
 app.post(PREFIX+'/api/tasks/:id/runs/:runId/stop',action(r=>r.api.stopRun(r.uid,r.params.id,r.params.runId)));
 app.delete(PREFIX+'/api/tasks/:id/runs/:runId',action(r=>r.api.deleteRun(r.uid,r.params.id,r.params.runId,r.body)));
 app.post(PREFIX+'/api/tasks/:id/points',action(r=>r.api.points(r.uid,r.params.id,r.body,r.operationSignal)));
 app.use(PREFIX,express.static(dist,{index:'index.html',redirect:false}));
 app.use((error,_req,res,_next)=>{if(res.headersSent||res.destroyed)return res.destroy();const code=typeof error.code==='string'&&/^[a-z][a-z_]+$/.test(error.code)?error.code:error.type==='entity.too.large'?'size_limit':'cli_failed';res.status(error.status>=400&&error.status<=599?error.status:500).json({error:code});});
 return app;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 process.umask(0o177);if(process.platform!=='linux'||process.getuid()===0)throw new Error('Requires non-root Linux application account.');
 const state=join(await fs.realpath(process.env.TRIM_PKGVAR),'workflow'),app=createGatewayApp({stateDir:state,tempDir:join(process.env.TRIM_PKGTMP,'private')}),socket=process.env.DB_GATEWAY_SOCKET??join(process.env.TRIM_APPDEST,'duplicity-backup.sock');
 await app.locals.workflow.init();
 const server=app.listen(socket,async()=>{await fs.chmod(socket,0o600);});
 const stop=async()=>{server.close();await app.locals.workflow.close();await fs.rm(socket,{force:true});};process.once('SIGTERM',()=>stop().then(()=>process.exit(0)));process.once('SIGINT',()=>stop().then(()=>process.exit(0)));
}
