import React,{useState} from 'react';
import {createWithDefinitions} from './backup-api.mjs';
import {CredentialFields} from './backup-definitions.jsx';
import {Time,ErrorBox} from './backup-ui.jsx';

export function createExport(request,data,{name,credential,targetId}){
 return createWithDefinitions(request,async add=>{
  const source=data.sources.find(s=>s.type==='self-config')??await add('sources','应用配置','self-config',{scope:'complete-takeover'});
  const archive=data.processors.find(p=>p.type==='archive'&&p.ext.direction==='pack')
   ??await add('processors','配置归档','archive',{format:'json',direction:'pack'});
  const compression=data.processors.find(p=>p.type==='compression'&&p.ext.direction==='compress')
   ??await add('processors','配置压缩','compression',{algorithm:'gzip',direction:'compress'});
  const encryption=await add('processors',name+' · 加密','encryption',{format:'aes-256-gcm',direction:'encrypt',credential});
  const nodes=[archive,compression,encryption].map((p,i)=>({nodeId:'node-'+(i+1),processorId:p.id}));
  const processor=await add('processors',name+' · 处理链','chain',{nodes});
  const fileName='duplicity-backup.bin';
  const target=targetId?data.targets.find(t=>t.id===targetId&&t.type==='file')
   :data.targets.find(t=>t.type==='download'&&t.ext.fileName===fileName)??await add('targets','配置包下载','download',{fileName});
  return {name,type:'export-config',processorId:processor.id,targetId:target.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}};
 });
}
export function ExportForm({data,onDirty,onCancel,onSave,onSelect}){
 const [targetId,setTarget]=useState('');
 const files=data.targets.filter(t=>t.type==='file');
 return <>
  {data.tasks.filter(t=>t.type==='export-config').map(task=><div key={task.id} className="activity"><b>{task.name}</b><button className="link" onClick={()=>onSelect(task.id)}>查看任务</button></div>)}
  <form autoComplete="off" onChange={onDirty} onSubmit={e=>{e.preventDefault();onSave(Object.fromEntries(new FormData(e.currentTarget)));}}>
   <label>任务名称<input name="name" required maxLength="250" defaultValue="导出配置"/></label>
   <label>导出位置<select name="targetId" value={targetId} onChange={e=>setTarget(e.target.value)}><option value="">手动下载</option>{files.map(t=><option key={t.id} value={t.id}>{t.name} · 文件目标</option>)}</select></label>
   <p className="caption">{targetId?'创建后请在定时设置中启用计划。':'下载链接仅本次执行用户可用，15 分钟后失效。定时导出请先在备份目标中创建文件目标。'}</p>
   <CredentialFields/>
   <p className="note warning">请另行保存口令。完整配置包含私有凭据和 Remote 定义，不含用户文件。将创建可复用的 JSON 归档 → gzip 压缩 → 加密处理链和可见任务。</p>
   <div className="panel-footer"><button type="button" onClick={onCancel}>取消</button><button className="primary">{targetId?'创建并设置计划':'创建并执行'}</button></div>
  </form>
 </>;
}

const labels={sources:'来源',processors:'处理器',targets:'备份目标',tasks:'任务',generations:'历史代次',rcloneDefinitions:'Remote'};
const limit=65*1024*1024+4121;
export function ImportForm({onDirty,onCancel,onPreview,onApply}){
 const [preview,setPreview]=useState(null),[oversize,setOversize]=useState(false);
 function submit(event){
  event.preventDefault();
  const {file,password}=event.currentTarget.elements;
  if(oversize||!file.files.length)return;
  const body=file.files[0],secret=password.value;password.value='';
  onPreview(async request=>{
   const {uploadId}=await request('config/import/upload',{method:'POST',body,upload:true});
   return request('config/import/preview',{method:'POST',body:{uploadId,password:secret}});
  },setPreview);
 }
 if(preview)return <>
  <h3>确认配置内容</h3><dl className="kv">{Object.entries(labels).map(([key,label])=><React.Fragment key={key}><dt>{label}</dt><dd>{preview.counts[key]} 个{preview.names[key]?.length>0&&<p>{preview.names[key].join('、')}</p>}</dd></React.Fragment>)}</dl>
  <p className="caption">预览有效至 <Time value={preview.expiresAt}/></p>
  <p className="note warning">将停止所有正在执行的任务并整体替换现有配置。配置包包含历史代次，不含运行记录，现有运行记录将被清除。导入后暂停 {preview.pausedSchedules} 个已启用的计划。请先保存当前配置。</p>
  <div className="panel-footer"><button onClick={()=>setPreview(null)}>重新选择</button><button className="danger" onClick={()=>onApply(preview.token)}>确认替换配置</button></div>
 </>;
 return <form autoComplete="off" onSubmit={submit} onChange={onDirty}>
  <label>配置包<input type="file" name="file" required onChange={e=>setOversize(e.target.files[0]?.size>limit)}/></label>
  <label>解密口令<input type="password" name="password" required autoComplete="new-password" maxLength="4096"/></label>
  <p className="caption">上传加密配置包以核对来源、任务和计划。确认替换之前不会更改配置。</p>
  <ErrorBox code={oversize?'size_limit':''}/>
  <div className="panel-footer"><button type="button" onClick={onCancel}>取消</button><button className="primary" disabled={oversize}>预览配置</button></div>
 </form>;
}

// Only a non-authorizing operation ID survives reload. Passwords and API
// tokens remain in memory. Never attribute a prior operation to a lost POST.
const key='duplicity-backup.importOperation';
export function pendingImport(){try{return sessionStorage.getItem(key);}catch{return null;}}
export function rememberImport(id){try{if(id)sessionStorage.setItem(key,id);else sessionStorage.removeItem(key);}catch{}}
export async function applyImport(request,token){
 rememberImport('pending');
 try{
  const {operationId}=await request('config/import/apply',{method:'POST',body:{token}});
  rememberImport(operationId);
  return operationId;
 }catch(error){
  if(error.code!=='transport_failed'){rememberImport(null);throw error;}
  // The service deduplicates an accepted apply by token, even after it finishes.
  try{
   const {operationId}=await request('config/import/apply',{method:'POST',body:{token}});
   rememberImport(operationId);return operationId;
  }catch{return 'pending';}
 }
}
