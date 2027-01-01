import React,{useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {RclonePersonalSource} from './backup-rclone-sources.jsx';
import {appendRcloneTemplate,rcloneTemplates} from './backup-rclone-templates.mjs';
import {RequiredMark,ErrorBox} from './backup-ui.jsx';
import {RcloneLanDiscovery} from './backup-lan-discovery.jsx';
import {RcloneRemoteForm} from './backup-rclone-remote-form.jsx';

import {resolveImportSelection} from './backup-rclone-import-selection.mjs';

const methods=[['paste','粘贴文本'],['upload','上传文件'],['personal','个人配置'],['nas','NAS 文件'],['discovery','局域网发现']];

export function RcloneImportForm({request,shares=[],onDiscover,onPreview,onSave,onCancel,onDirty,busy,revision,existingNames=[],onCreateRemote,onIdentityError}){
 const [candidate,setCandidate]=useState(null),[creating,setCreating]=useState(false);
 const [tab,setTab]=useState('personal'),[config,setConfig]=useState(''),[uploaded,setUploaded]=useState(null),[reading,setReading]=useState(false);
 const [personal,setPersonal]=useState(null),[shareId,setShareId]=useState(shares.find(s=>s.readable)?.id??''),[path,setPath]=useState('');
 const [preview,setPreview]=useState(null),[names,setNames]=useState([]),[replace,setReplace]=useState(false);
 const [pasteError,setPasteError]=useState(''),[uploadError,setUploadError]=useState(''),[templateStatus,setTemplateStatus]=useState('');
 const [sourceError,setSourceError]=useState('');
 const prefix=useId(),textarea=useRef(null),fileInput=useRef(null),tabs=useRef([]),uploadVersion=useRef(0),pending=useRef(null),templateSelection=useRef(null);
 useEffect(()=>()=>{uploadVersion.current++;},[]);
 useLayoutEffect(()=>{const selection=templateSelection.current;if(selection){templateSelection.current=null;textarea.current?.focus();textarea.current?.setSelectionRange(selection.selectionStart,selection.selectionEnd);}},[config]);
 function changeTab(index){setTab(methods[index][0]);setSourceError('');tabs.current[index]?.focus();}
 function selectPersonal(selection){setPersonal(selection);setSourceError('');}
 function tabKey(e,index){const next=e.key==='ArrowRight'?(index+1)%methods.length:e.key==='ArrowLeft'?(index+methods.length-1)%methods.length:e.key==='Home'?0:e.key==='End'?methods.length-1:null;if(next!==null){e.preventDefault();changeTab(next);}}
 function insertTemplate(type){
  try{const result=appendRcloneTemplate(config,type);templateSelection.current=result;setConfig(result.config);setPasteError('');setSourceError('');setTemplateStatus('已插入 '+type.toUpperCase()+' 模板。'+rcloneTemplates[type].help);onDirty();}
  catch{setPasteError('内容超过 64 KiB，请精简配置后再插入模板。');}
 }
 async function upload(e){
  const file=e.target.files?.[0];e.target.value='';if(!file)return;
  const version=++uploadVersion.current;setUploaded(null);setUploadError('');setSourceError('');setReading(true);onDirty();
  try{if(file.size>65536)throw Error('配置文件超过 64 KiB，请选择更小的文件。');let content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());}catch{throw Error('无法读取 UTF-8 配置文件，请检查文件编码后重新选择。');}if(!content.trim())throw Error('配置文件内容为空，请选择包含 Remote 的配置文件。');if(version===uploadVersion.current)setUploaded({name:file.name,size:file.size,config:content});}
  catch(e){if(version===uploadVersion.current)setUploadError(e.message);}finally{if(version===uploadVersion.current)setReading(false);}
 }
 function submit(e){
  e.preventDefault();if(tab==='discovery')return;setSourceError('');let body,detail;
  if(tab==='personal'){if(!personal)return;body={source:{kind:'personal',id:personal.id}};detail=personal.path;}
  else if(tab==='nas'){body={source:{kind:'nas',shareId,path}};detail=(shares.find(s=>s.id===shareId)?.label??'')+' / '+path;}
  else{const content=tab==='upload'?uploaded?.config:config;if(!content||tab==='upload'&&reading)return;if(new TextEncoder().encode(content).length>65536){setPasteError('配置内容超过 64 KiB，请精简后再预览。');return;}body={config:content};detail=tab==='upload'?uploaded.name+' · '+uploaded.size+' 字节':'手动粘贴的配置文本';}
  const origin={method:methods.find(([id])=>id===tab)[1],detail};
  onPreview(body,result=>{pending.current=body;setPreview({...result,origin});setNames(result.remotes.filter(r=>r.importable&&!r.cycle?.length).map(r=>r.name));setReplace(false);onDirty();},e=>setSourceError(e.code??'transport_failed'));
 }
 const disabledPreview=busy||(tab==='personal'?!personal:tab==='upload'?reading||!uploaded?.config:tab==='paste'?!config.trim():!shareId||!path.trim());
 const selection=preview?resolveImportSelection(preview,names):{names:[],requiredBy:{},missing:[]};
 const conflicts=preview?.remotes.filter(r=>selection.names.includes(r.name)&&r.exists)??[];
 return <div className="rclone-import">
  <ol className="steps" aria-label="导入步骤"><li className={!preview&&!creating?'current':'done'}>1 · 选择配置来源</li><li className={preview||creating?'current':''}>2 · {tab==='discovery'?'补充连接信息':'确认 Remote'}</li></ol>
  <form aria-label="导入 rclone 配置" autoComplete="off" onSubmit={submit} hidden={!!preview||creating}>
   <fieldset disabled={busy||!!preview||creating}>
    <div className="tabs rclone-import-tabs" role="tablist" aria-label="配置导入方式">{methods.map(([id,label],index)=><button type="button" role="tab" key={id} id={prefix+'-tab-'+id} aria-controls={prefix+'-pane-'+id} aria-selected={tab===id} tabIndex={tab===id?0:-1} ref={el=>{tabs.current[index]=el;}} className={tab===id?'active':''} onClick={()=>changeTab(index)} onKeyDown={e=>tabKey(e,index)}>{label}</button>)}</div>
    <section role="tabpanel" id={prefix+'-pane-paste'} aria-labelledby={prefix+'-tab-paste'} hidden={tab!=='paste'}><fieldset disabled={busy||tab!=='paste'}>
     <h3>粘贴配置文本</h3><p className="caption">粘贴已有配置，或插入一份精简模板开始填写。</p>
     <label htmlFor={prefix+'-config'}>配置内容<RequiredMark/></label>
     <div className="rclone-template-tools" role="group" aria-label="插入配置模板"><span>插入模板</span>{Object.keys(rcloneTemplates).map(type=><button type="button" key={type} aria-label={'插入 '+(type==='webdav'?'WebDAV':type.toUpperCase())+' 模板'} onClick={()=>insertTemplate(type)}>{type==='webdav'?'WebDAV':type.toUpperCase()}</button>)}</div>
     <textarea ref={textarea} id={prefix+'-config'} aria-label="导入配置文本" aria-describedby={prefix+'-template-help '+prefix+'-template-status'} required spellCheck={false} value={preview?'':config} placeholder="点击上方按钮插入模板，或在此粘贴 rclone.conf 内容。" onChange={e=>{setConfig(e.target.value);setPasteError('');setSourceError('');setTemplateStatus('');onDirty();}}/>
     <p className="caption" id={prefix+'-template-help'}>模板追加到末尾，保留已有内容；请修改 Remote 名称及连接参数。</p><p className="rclone-template-status" id={prefix+'-template-status'} role="status">{templateStatus}</p>
     {pasteError&&<div className="note error" role="alert">{pasteError}</div>}
    </fieldset></section>
    <section role="tabpanel" id={prefix+'-pane-upload'} aria-labelledby={prefix+'-tab-upload'} hidden={tab!=='upload'}><fieldset disabled={busy||tab!=='upload'}>
     <h3>上传电脑上的配置文件</h3><p className="caption">选择 UTF-8 明文 rclone 配置文件。仅显示文件信息，配置正文不会在此展开。</p>
     <div className="rclone-upload-zone"><div className="rclone-upload-icon" aria-hidden="true">↑</div><b>选择 rclone.conf 文件</b><p className="caption">.conf、.ini 或 .txt · 最大 64 KiB</p><button type="button" onClick={()=>fileInput.current?.click()}>{uploaded?'重新选择文件':'选择文件'}</button><input ref={fileInput} hidden type="file" aria-label="上传 rclone 配置文件" accept=".conf,.ini,.txt,text/plain" onChange={upload}/></div>
     {reading&&<p role="status">正在读取配置文件…</p>}{uploaded&&<div className="rclone-upload-meta" role="status"><b>{uploaded.name}</b><small>{uploaded.size} 字节 · 已选择，可预览</small></div>}
     {uploadError&&<div className="note error" role="alert">{uploadError}</div>}
    </fieldset></section>
    <section role="tabpanel" id={prefix+'-pane-personal'} aria-labelledby={prefix+'-tab-personal'} hidden={tab!=='personal'}><fieldset disabled={busy||tab!=='personal'}><RclonePersonalSource onDiscover={onDiscover} onSelect={selectPersonal} busy={busy}/></fieldset></section>
    <section role="tabpanel" id={prefix+'-pane-nas'} aria-labelledby={prefix+'-tab-nas'} hidden={tab!=='nas'}><fieldset disabled={busy||tab!=='nas'}>
     <h3>从 NAS 文件导入</h3><p className="caption">选择已授权目录，并填写配置文件在目录内的相对路径。</p>
     <label>NAS 授权目录<RequiredMark/><select aria-label="NAS 配置所在目录" required value={shareId} onChange={e=>{setShareId(e.target.value);setSourceError('');onDirty();}}><option value="">请选择目录</option>{shares.filter(s=>s.readable).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
     <label>配置文件相对路径<RequiredMark/><input aria-label="NAS 配置相对路径" required value={path} onChange={e=>{setPath(e.target.value);setSourceError('');onDirty();}} placeholder="例如 configs/rclone.conf"/><span className="hint">相对于所选目录，无需填写完整 NAS 路径。</span></label>
     <p className="caption">仅读取当前用户可读且已授权给应用的文件。{!shares.some(s=>s.readable)&&'暂无可读取的授权目录，请先在应用设置中授权目录。'}</p>
    </fieldset></section>
    <section role="tabpanel" id={prefix+'-pane-discovery'} aria-labelledby={prefix+'-tab-discovery'} hidden={tab!=='discovery'}><RcloneLanDiscovery request={request} active={tab==='discovery'&&!preview&&!creating} busy={busy} onDirty={onDirty} onIdentityError={onIdentityError} onSelect={row=>{setCandidate(previous=>previous?.host===row.host&&previous?.port===row.port?previous:row);setCreating(true);}}/></section>
    {tab!=='discovery'&&<><ErrorBox code={sourceError}/><ImportNote/><div className="panel-footer"><button type="button" onClick={onCancel}>取消</button><button className="primary" disabled={disabledPreview}>预览导入</button></div></>}
   </fieldset>
  </form>
  {candidate&&<section hidden={!creating} aria-label="发现设备的连接配置"><h3>连接到 {candidate.name||candidate.host}</h3><p className="caption">服务器地址已填入，补充访问所需的信息。</p><RcloneRemoteForm key={candidate.host+':'+candidate.port} initialFields={{type:'smb',host:candidate.host,port:String(candidate.port)}} typeLocked existingNames={existingNames} revision={revision} onDirty={onDirty} busy={busy} inactive={!creating} cancelLabel="返回发现结果" onCancel={()=>setCreating(false)} onSave={onCreateRemote}/></section>}
  {preview&&<>
   <h3>确认导入 Remote</h3><p className="caption">仅复制勾选的配置，未勾选项和其他已有 Remote 保留。密码和 Token 不回显。</p>
   <div className="rclone-preview-source"><b>来源：{preview.origin.method}</b><span>{preview.origin.detail}</span></div>
   {preview.remotes.map(r=><div className="rclone-import-remote" key={r.name}><label className="option-row"><input type="checkbox" aria-label={'导入 '+r.name} checked={selection.names.includes(r.name)} disabled={!r.importable||busy||!!selection.requiredBy[r.name]?.length} onChange={e=>{setNames(n=>e.target.checked?[...n,r.name]:n.filter(v=>v!==r.name));onDirty();}}/>{r.name} · {r.type}</label>{selection.requiredBy[r.name]?.length>0&&<small className="caption">必需依赖：{selection.requiredBy[r.name].join('、')}</small>}<span className={'pill '+(r.importable?'':'bad')}>{!r.importable?'不支持，不导入':r.exists?'同名 Remote':r.ready?'可导入':'可导入，需补充主机密钥/必填配置'}</span></div>)}
   {conflicts.length>0&&<><div className="note warning">将替换 {conflicts.length} 个同名 Remote，影响关联目标和任务；位置变化保留旧仓库代次。</div><label className="option-row"><input aria-label="替换同名 Remote" type="checkbox" checked={replace} disabled={busy} onChange={e=>{setReplace(e.target.checked);onDirty();}}/>确认替换同名 Remote</label></>}
   {selection.missing.length>0&&<div className="note error" role="alert">缺少或无效的依赖：{selection.missing.join('、')}。请返回补齐配置或解除相关选择。</div>}<p className="caption">已选择 {selection.names.length} 个 Remote</p><ImportNote/>
   <div className="panel-footer"><button type="button" disabled={busy} onClick={()=>{setPreview(null);setReplace(false);onDirty();}}>返回修改</button><button type="button" className="primary" disabled={busy||!selection.names.length||selection.missing.length>0||conflicts.length>0&&!replace} onClick={()=>onSave({...(preview.sourceToken?{sourceToken:preview.sourceToken}:{config:pending.current.config}),names:selection.names,replace,expectedRevision:preview.revision})}>确认导入</button></div>
  </>}
 </div>;
}

function ImportNote(){return <div className="rclone-import-note">仅复制选中的 Remote，原文件和权限保持不变。<br/>导入后保存到应用专用配置，供应用管理员使用；加密文件请先自行导出明文。</div>;}
