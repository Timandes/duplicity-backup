import {OrderedRow,describe,recipe} from './backup-definitions.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {relativePath,defaultTargetName,parseBindings,capabilities,validateConfigRecipe,fail} from '../backup-entity-validation.mjs';
import {RequiredMark,ErrorBox,Limits,TaskSummary,Time,targetKind,targetLocation,readiness} from './backup-ui.jsx';
import {RemoteDirectoryPicker} from './backup-remote-directory-picker.jsx';
import {isOpenWrt,openWrtNames} from '../backup-openwrt-model.mjs';
import {OpenWrtFields,readOpenWrtConnection} from './backup-openwrt.jsx';
export {targetKind,targetLocation};
const Steps=({step,labels})=><ol className="steps">{labels.map((label,i)=><li key={label} aria-current={i===step?'step':undefined} className={i===step?'current':i<step?'done':''}>{i+1}. {label}</li>)}</ol>;
export function TargetForm({suspended=false,target,tasks=[],shares,remotes=[],rcloneRevision,onBrowseRemote,onValidateRemote,onManage,onSave,onCancel,onDirty,busy}){
 const loc=target?.ext.location??target?.ext;
 const [draft,set]=useState(()=>({name:target?.name??'',type:target?.type??'duplicity',kind:loc?.kind??'rclone',shareId:loc?.shareId??'',path:loc?.path??'',url:loc?.url??'s3://',remote:loc?.remote??'',fileName:loc?.fileName??'backup.bin',credentials:{}}));
 const [replace,setReplace]=useState(!loc?.credentialConfigured),[confirming,setConfirming]=useState(false);const pending=useRef(null);
 const withLocation=['file','duplicity'].includes(draft.type);
 const [browsing,setBrowsing]=useState(false),browseButton=useRef(null),selectedRemote=remotes.find(remote=>remote.name===draft.remote);
 useEffect(()=>()=>{pending.current=null;},[]);
 const refs=tasks.filter(t=>t.targetId===target?.id),credentialsNeeded=replace||draft.kind!==loc?.kind||draft.url!==loc?.url;
 function change(patch){set(d=>({...d,...patch}));onDirty();}
 function submit(e){
  e.preventDefault();if(withLocation&&draft.kind==='rclone'&&!selectedRemote?.ready)return;
  const {type,name,kind,shareId,path,remote,url,fileName}=draft;
  const ext={schemaVersion:1};
  if(isOpenWrt(type))ext.connection=readOpenWrtConnection(Object.fromEntries(new FormData(e.currentTarget)));
  else if(type==='download')ext.fileName=fileName;
  else if(type==='directory')Object.assign(ext,{shareId,path,mode:'create-new'});
  else if(kind==='local')ext.location={kind,shareId,path};
  else if(kind==='rclone')ext.location={kind,remote,path};
  else ext.location={kind,url,credentials:Object.fromEntries(Object.entries(draft.credentials).filter(([,v])=>v||v===null))};
  const body={type,name,ext,...(target?{expectedRevision:target.revision}:{})};
  const changed=target&&(isOpenWrt(type)||['kind','shareId','path','url','remote','fileName'].some(k=>(ext.location??ext)[k]!==loc[k])||Object.keys(ext.location?.credentials??{}).length>0);
  set(d=>({...d,credentials:{}}));
  if(changed&&refs.length){pending.current=body;setConfirming(true);}else onSave(body);
 }
 if(confirming)return <><div className="note warning">更新目标将影响 {refs.length} 个关联任务。位置变化将建立新仓库代次，旧恢复点及其口令保留；凭据更换会用于同位置的恢复。</div><div className="summary"><b>{draft.name.trim()||defaultTargetName(pending.current,shares.find(s=>s.id===draft.shareId)?.label)}</b><p>{targetLocation(pending.current,shares)}</p></div>{refs.map(t=><p key={t.id}>{t.name}</p>)}<div className="panel-footer"><button onClick={()=>{pending.current=null;setConfirming(false);}}>返回编辑</button><button className="primary" disabled={busy} onClick={()=>{const body=pending.current;pending.current=null;setConfirming(false);onSave(body);}}>确认更新目标</button></div></>;
 return <><form aria-label={target?'编辑备份目标':'创建备份目标'} autoComplete="off" onSubmit={submit}><fieldset disabled={busy}>
  <label>目标名称<input aria-label="目标名称" placeholder="留空使用目标位置" maxLength="260" value={draft.name} onChange={e=>change({name:e.target.value})}/></label>
  <label>目标类型<RequiredMark/><select aria-label="目标类型" disabled={!!target} required value={draft.type} onChange={e=>change({type:e.target.value,credentials:{},path:''})}>{['duplicity','file','directory','download',...Object.keys(openWrtNames)].map(k=><option key={k} value={k}>{targetKind(k)}</option>)}</select></label>
  {withLocation&&<label>存储位置<RequiredMark/><select aria-label="存储位置" required value={draft.kind} onChange={e=>change({kind:e.target.value,credentials:{},path:''})}>{['local','native','rclone'].map(k=><option key={k} value={k}>{targetKind(k)}</option>)}</select></label>}
  {isOpenWrt(draft.type)?<OpenWrtFields key={draft.type} type={draft.type} connection={target?.ext.connection} onDirty={onDirty}/>:draft.type==='download'?<label>下载文件名<RequiredMark/><input aria-label="下载文件名" name="fileName" required maxLength="255" value={draft.fileName} onChange={e=>change({fileName:e.target.value})}/></label>:draft.type==='directory'||draft.kind==='local'?<><label>目标共享<RequiredMark/><select aria-label="目标共享" required value={draft.shareId} onChange={e=>change({shareId:e.target.value})}><option value="" disabled>选择获授权可写共享</option>{shares.filter(s=>s.writable).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label><label>目标相对路径{draft.type==='directory'&&<RequiredMark/>}<input aria-label="目标相对路径" required={draft.type==='directory'} maxLength="1024" value={draft.path} onChange={e=>change({path:e.target.value})} placeholder="例如 Backup"/><span className="hint">{draft.type==='directory'?'只可创建新目录，不覆盖已有内容。':'仅可使用所选授权共享内的相对路径。'}</span></label></>:draft.kind==='rclone'?<>
   <label>Remote 名称<RequiredMark/><select aria-label="Remote 名称" required value={draft.remote} onChange={e=>change({remote:e.target.value})}><option value="" disabled>选择应用配置中的 Remote</option>{draft.remote&&!selectedRemote&&<option value={draft.remote} disabled>{draft.remote}（已不存在，请重新选择）</option>}{remotes.map(r=><option key={r.name} value={r.name} disabled={!r.ready}>{r.name} · {r.type}{r.ready?'':'（待补充配置）'}</option>)}</select></label><label>远端路径<div className="remote-path-field"><input aria-label="远端路径" maxLength="1024" value={draft.path} onChange={e=>change({path:e.target.value})} placeholder="留空为远端根目录"/><button ref={browseButton} type="button" disabled={!selectedRemote?.ready||!onBrowseRemote||!onValidateRemote} onClick={()=>setBrowsing(true)}>浏览…</button></div><span className="hint">{selectedRemote?.ready?'可以直接填写，也可以选择远端已有目录。':'请先选择可用的 Remote，再浏览远端目录。'}</span></label>
   <p className="caption">连接和凭据由下方「rclone 配置」统一管理；此目标只引用 Remote。</p><button type="button" className="link" onClick={onManage}>新建或导入 Remote</button>
  </>:<><label>后端 URL<RequiredMark/><input aria-label="后端 URL" required maxLength="1024" value={draft.url} onChange={e=>change({url:e.target.value,credentials:e.target.value.split(':')[0]===draft.url.split(':')[0]&&draft.credentials.sessionToken!==null?draft.credentials:{}})}/></label><p className="caption">s3://bucket/path、sftp://host/path、webdavs://host/path。不要在 URL 中填写账号或密码；未标星的凭据可选，按远端认证要求填写。</p>
   {!credentialsNeeded?<div className="note">凭据已配置，保留已保存凭据。<button type="button" className="link" onClick={()=>{setReplace(true);onDirty();}}>更换凭据</button></div>:(/^s3:/i.test(draft.url)?['accessKey','secretKey','sessionToken']:['username','password',...(draft.url.startsWith('sftp:')?['knownHosts']:[])]).map(key=><label key={key}>{{accessKey:'Access Key',secretKey:'Secret Key',sessionToken:'Session Token（可选）',username:'用户名',password:'密码',knownHosts:'SSH known_hosts 主机密钥行'}[key]}{draft.url.startsWith('sftp:')&&['username','knownHosts'].includes(key)&&<RequiredMark/>}<input aria-label={key} disabled={draft.credentials[key]===null} type={['password','secretKey','sessionToken'].includes(key)?'password':'text'} autoComplete="new-password" spellCheck={false} required={draft.url.startsWith('sftp:')&&['username','knownHosts'].includes(key)} maxLength={key==='knownHosts'?16384:4096} value={draft.credentials[key]??''} onChange={e=>change({credentials:{...draft.credentials,[key]:e.target.value}})}/></label>)}
   {credentialsNeeded&&loc?.credentialConfigured&&draft.url===loc.url&&/^s3:/i.test(draft.url)&&<>
    <label className="option-row"><input type="checkbox" checked={draft.credentials.sessionToken===null} onChange={e=>change({credentials:{...draft.credentials,sessionToken:e.target.checked?null:''}})}/>清除已保存的 Session Token</label>
    <p className="caption">留空沿用原值。改用长期密钥时，勾选此项可同时清除该连接历史代次的临时令牌。</p>
   </>}
  </>}
  {withLocation&&<p className="caption">测试连接、备份和恢复复用已保存凭据。密钥不会回显。</p>}<div className="panel-footer"><button type="button" onClick={onCancel}>取消</button><button className="primary" disabled={withLocation&&draft.kind==='rclone'&&!selectedRemote?.ready}>保存目标</button></div>
 </fieldset></form>{browsing&&!suspended&&<RemoteDirectoryPicker remote={selectedRemote??{name:draft.remote,type:'rclone'}} initialPath={draft.path} revision={rcloneRevision} onBrowse={(body,signal)=>onBrowseRemote(draft.remote,body,signal)} onValidate={(expectedRevision,signal)=>onValidateRemote(draft.remote,expectedRevision,signal)} onClose={()=>{setBrowsing(false);browseButton.current?.focus();}} onSelect={path=>{change({path});setBrowsing(false);browseButton.current?.focus();}}/>}</>;
}
export function TaskForm({task,data,onSave,onCancel,onDirty,busy}){
 const [step,setStep]=useState(0),[error,setError]=useState('');
 const [draft,set]=useState(()=>({name:task?.name??'',type:task?.type??'backup',processorId:task?.processorId??'',targetId:task?.targetId??''}));
 const [rows,setRows]=useState(()=>task?.ext.sources??[{sourceId:'',mountPath:''}]);
 const {type,processorId,targetId}=draft;
 const sources=data.sources.filter(s=>type==='export-config'?s.type==='self-config':['directory','file'].includes(s.type)||isOpenWrt(s.type));
 const processors=data.processors.map(p=>{
  const info=recipe(p,data.processors);
  let compatible=!info.input||info.input==='files';
  if(type==='export-config'){
   try{validateConfigRecipe(info.steps);}catch{compatible=false;}
  }
  return {...p,...info,compatible};
 });
 const selected=processors.find(p=>p.id===processorId);
 const body={...draft,ext:{schemaVersion:1,sources:rows},...(task?{expectedRevision:task.revision}:{})};
 function validateTarget(target){
  if(!selected?.compatible)fail('incompatible_processor');
  const sourcesSnapshot=rows.map(row=>({...row,source:sources.find(s=>s.id===row.sourceId)??fail('source_not_found')}));
  capabilities({type,schedule:task?.schedule,retention:task?.retention??{mode:'all'}},{sourcesSnapshot,processorSnapshot:selected.tree,targetSnapshot:target});
 }
 const scheduledExport=type==='export-config'&&task?.schedule?.enabled;
 const targets=data.targets.filter(target=>{
  try{validateTarget(target);return true;}catch{return false;}
 });
 function change(patch){set(d=>({...d,...patch}));setError('');onDirty();}
 function update(next){setRows(next);change({});}
 function edit(row,patch){update(rows.map(r=>r===row?{...r,...patch}:r));}
 function submit(e){
  e.preventDefault();
  try{
   parseBindings(rows);
   for(const row of rows){
    const source=sources.find(s=>s.id===row.sourceId)??fail('source_not_found');
    if(source.type==='file'&&!row.mountPath)fail('invalid_path');
   }
   if(step>=1&&!selected?.compatible)fail('incompatible_processor');
   if(step>=2)validateTarget(data.targets.find(t=>t.id===targetId)??fail('invalid_target'));
   if(step<3){setError('');setStep(step+1);return;}
   onSave(body);
  }catch(e){setError(e.code??'invalid_task');}
 }
 return <><Steps step={step} labels={['来源','处理器','备份目标','确认']}/>
 <form aria-label={task?'编辑备份任务':'创建备份任务'} autoComplete="off" onSubmit={submit}><fieldset disabled={busy}>
 {step===0?<>
  <label>任务类型<select aria-label="任务类型" disabled={!!task} value={type} onChange={e=>{setRows([{sourceId:'',mountPath:''}]);change({type:e.target.value,processorId:'',targetId:''});}}>
   <option value="backup">备份</option><option value="export-config">导出配置</option>
  </select></label>
  <label>任务名称<input aria-label="任务名称" value={draft.name} onChange={e=>change({name:e.target.value})} placeholder="留空自动命名" maxLength="260"/></label>
  {!sources.length&&<p className="note">{type==='backup'?'请先在「来源」中新建共享目录或共享文件。':'请先创建应用配置来源，也可在「设置」中直接导出配置。'}</p>}
  {rows.map((row,i)=>{
   const source=sources.find(s=>s.id===row.sourceId),required=rows.length>1||source?.type==='file';
   return <OrderedRow key={i} index={i} label="来源" rows={rows} onChange={update}>
    <label>来源 {i+1}<RequiredMark/><select aria-label={'来源 '+(i+1)} value={row.sourceId} required onChange={e=>edit(row,{sourceId:e.target.value,...(isOpenWrt(sources.find(s=>s.id===e.target.value)?.type)?{mountPath:''}:{})})}><option value="">选择已保存来源</option>
     {sources.map(s=><option key={s.id} value={s.id} disabled={rows.length>1&&isOpenWrt(s.type)}>{s.name}</option>)}
    </select></label>
    {source&&<small className="caption">{describe(source,data)}</small>}
    {type==='backup'&&!isOpenWrt(source?.type)&&<label>挂载路径{required&&<RequiredMark/>}<input aria-label={'挂载路径 '+(i+1)} required={required} value={row.mountPath} maxLength="1024" placeholder={required?'例如 photos 或 docs/list.txt':'留空挂载至根目录'} onChange={e=>edit(row,{mountPath:e.target.value})}/></label>}
   </OrderedRow>;
  })}
  {type==='backup'&&!rows.some(row=>isOpenWrt(sources.find(s=>s.id===row.sourceId)?.type))&&<><button type="button" disabled={rows.length>=256} onClick={()=>update([...rows,{sourceId:'',mountPath:''}])}>添加来源</button><p className="caption">多来源需分别填写相对挂载路径，不能重复或互相包含。</p></>}
 </>:step===1?<>
  <label>处理器<RequiredMark/><select aria-label="处理器" required value={processorId} onChange={e=>change({processorId:e.target.value,targetId:''})}>
   <option value="">选择处理器或处理链</option>{processors.map(p=><option key={p.id} value={p.id} disabled={!p.compatible}>{p.name} · {p.label}</option>)}
  </select></label>
  {selected&&<p className="note">{describe(selected,data)}</p>}
  <p className="caption">{type==='export-config'?'仅可选 JSON 打包、可选 gzip 压缩后加密的处理链。':'请选择可接收文件树的处理器。'}可在「处理器」中创建或编辑。</p>
 </>:step===2?<>
  <label>备份目标<RequiredMark/><select aria-label="备份目标" required value={targetId} onChange={e=>change({targetId:e.target.value})}>
   <option value="">选择已保存目标</option>{targets.map(t=><option key={t.id} value={t.id}>{t.name} · {targetKind(t.type)}</option>)}
  </select></label>
  <p className="caption">{selected?.label}。仅显示与处理结果和当前保留策略兼容的目标。</p>
  {scheduledExport&&<p className="caption">定时导出使用文件目标。若要改为浏览器下载，请先停用计划。</p>}
  {!targets.length&&<p className="note">请先在「备份目标」中创建可用目标。</p>}
 </>:<>
  <TaskSummary task={{...body,schedule:task?.schedule}} data={data}/>
  <div className="note">{task?'修改内容会建立新代次，保留历史代次和计划。':'保存后不会立即执行。可在任务详情中设置计划。'}</div>
  <ErrorBox code={readiness(body,data)}/>{type==='backup'&&<Limits steps={selected?.steps}/>}
 </>}
 <ErrorBox code={error}/><div className="panel-footer"><button type="button" onClick={step?()=>{setError('');setStep(step-1);}:onCancel}>{step?'上一步':task?'取消编辑':'取消'}</button><button className="primary">{step===3?(task?'保存修改':'保存任务'):'下一步'}</button></div>
 </fieldset></form></>;
}
export function RestoreForm({point,task,shares,targets=[],openWrtType,onSave,onCancel,onDirty,busy}){
 const [mode,setMode]=useState('directory'),[targetId,setTarget]=useState('');
 const [shareId,setShare]=useState(shares.filter(s=>s.writable).length===1?shares.find(s=>s.writable).id:''),[destination,setDestination]=useState(''),[step,setStep]=useState(0),[error,setError]=useState('');
 const ssh=isOpenWrt(mode),choices=targets.filter(t=>t.type===openWrtType),selected=choices.find(t=>t.id===targetId);
 function submit(e){
  e.preventDefault();
  if(ssh){if(!selected){setError('invalid_target');return;}}
  else try{relativePath(destination,{empty:false});}catch{setError('invalid_path');return;}
  if(!step)setStep(1);else onSave(ssh?{targetId,point:point.id}:{shareId,destination,point:point.id});
 }
 return <><Steps step={step} labels={['恢复位置','确认创建']}/><form autoComplete="off" onSubmit={submit}><fieldset disabled={busy}>
 {step===0?<><div className="summary"><b>{task.name}</b><p>恢复点：<Time value={point.time}/></p></div>
  {isOpenWrt(openWrtType)&&<label>恢复方式<select aria-label="恢复方式" value={mode} onChange={e=>{setMode(e.target.value);setTarget(choices.length===1?choices[0].id:'');setError('');onDirty();}}><option value="directory">恢复到新目录</option><option value={openWrtType}>{openWrtNames[openWrtType]}</option></select></label>}
  {ssh?<><label>OpenWrt恢复目标<RequiredMark/><select aria-label="OpenWrt恢复目标" required value={targetId} onChange={e=>{setTarget(e.target.value);onDirty();}}><option value="">选择对应类别的 SSH 目标</option>{choices.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label><p className="note warning">执行时将替换目标对应类别的全部记录，其他配置保持原样。创建任务后，执行前还需预检并确认替换条数。</p>{!choices.length&&<p>请先在备份目标中创建对应类别的 OpenWrt 目标。</p>}</>:<>
   <label>目标共享<RequiredMark/><select aria-label="恢复目标共享" required value={shareId} onChange={e=>{setShare(e.target.value);onDirty();}}><option value="" disabled>选择已授权可写共享</option>{shares.filter(s=>s.writable).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
   <label>新目录相对路径<RequiredMark/><input aria-label="新目录相对路径" required maxLength="1024" value={destination} onChange={e=>{setDestination(e.target.value);setError('');onDirty();}} placeholder="例如 photos-restored"/></label><div className="note">恢复到尚不存在的新目录，不覆盖已有内容。</div><Limits restore/>
  </>}
 </>:<><div className="summary"><b>确认恢复位置</b><dl className="kv"><dt>任务</dt><dd>{task.name}</dd><dt>恢复点</dt><dd><Time value={point.time}/></dd><dt>目标</dt><dd>{ssh?selected?.name:(shares.find(s=>s.id===shareId)?.label+' / '+destination)}</dd></dl></div><p className="caption">{ssh?'仅创建恢复任务；执行前重新预检并确认对应类别全部替换。':'提交后重新核验授权、远端完整链和精确恢复点；已有目标将被拒绝。'}</p></>}
 <ErrorBox code={error}/><div className="panel-footer"><button type="button" onClick={step?()=>setStep(0):onCancel}>{step?'上一步':'取消'}</button><button className="primary">{step?'创建恢复任务':'下一步'}</button></div>
 </fieldset></form></>;
}
