import React,{useEffect,useState} from 'react';
import {RequiredMark,ErrorBox} from './backup-ui.jsx';

export function RcloneSourceChooser({shares,onDiscover,onPreview,onDirty,busy,children}){
 const [personal,setPersonal]=useState(null),[error,setError]=useState(''),[checking,setChecking]=useState(true),[id,setId]=useState('standard');
 const [shareId,setShareId]=useState(shares.find(s=>s.readable)?.id??''),[path,setPath]=useState('');
 function found(result){setPersonal(result);setId(result.sources.find(s=>s.state==='ready')?.id??'standard');}
 async function discover(){setChecking(true);setError('');try{found(await onDiscover());}catch(e){setError(e.code);}finally{setChecking(false);}}
 useEffect(()=>{let active=true;onDiscover().then(result=>{if(active)found(result);}).catch(e=>{if(active)setError(e.code);}).finally(()=>{if(active)setChecking(false);});return()=>{active=false;};},[]);
 return <>
  <section aria-label="当前用户个人配置" hidden={personal?.available===false}>
   <h3>导入当前用户的 rclone 配置</h3>
   <p className="caption">自动定位当前飞牛登录用户的标准配置位置。点击预览后读取，原文件和权限不变。</p>
   {checking?<p role="status">正在查找个人配置…</p>:error?<ErrorBox code={error}/>:<>
    <div className="rclone-source-list">
     {personal?.sources.map(item=><label className={'rclone-source-option'+(item.state!=='ready'?' is-unavailable':id===item.id?' is-selected':'')} key={item.id}>
      <input type="radio" name="personal-config" aria-label={item.id==='standard'?'标准个人配置':'旧版个人配置'} checked={id===item.id} disabled={busy||item.state!=='ready'} onChange={()=>setId(item.id)}/>
      <span className="rclone-source-copy">
       <span className="rclone-source-heading">
        <span>{item.id==='standard'?'标准个人配置':'旧版个人配置'}</span>
        <span className="rclone-source-state">{{ready:'已找到个人配置',missing:'未找到',denied:'当前用户无法读取',unsafe:'文件类型或所有者不受支持',too_large:'超过 64 KiB'}[item.state]}</span>
       </span>
       <code className="rclone-source-path">{item.path.split('/').map((part,index)=><React.Fragment key={index}>{index>0&&<>/<wbr/></>}{part}</React.Fragment>)}</code>
      </span>
     </label>)}
    </div>
    {!personal?.sources.some(item=>item.state==='ready')&&<p>未找到可读取的个人配置，可使用其他导入方式。</p>}
   </>}
   <div className="toolbar"><button type="button" className="primary" disabled={busy||checking||!personal?.sources.some(item=>item.id===id&&item.state==='ready')} onClick={()=>onPreview({source:{kind:'personal',id}})}>预览个人配置</button><button type="button" disabled={busy||checking} onClick={discover}>重新查找</button></div>
  </section>
  <details className="limits" open={personal?.available===false}><summary>其他导入方式</summary>
   <form aria-label="从 NAS 文件导入" onSubmit={e=>{e.preventDefault();onPreview({source:{kind:'nas',shareId,path}});}}><fieldset disabled={busy}>
    <h3>从已授权的 NAS 目录导入</h3>
    <label>NAS 授权目录<RequiredMark/><select aria-label="NAS 配置所在目录" required value={shareId} onChange={e=>{setShareId(e.target.value);onDirty();}}><option value="">请选择目录</option>{shares.filter(s=>s.readable).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
    <label>配置文件相对路径<RequiredMark/><input aria-label="NAS 配置相对路径" required value={path} onChange={e=>{setPath(e.target.value);onDirty();}} placeholder="例如 backup/rclone.conf"/></label>
    <p className="caption">仅读取已授权给应用且当前用户可读的文件。导入会复制所选 Remote，供应用管理员使用。</p>
    <button>预览 NAS 配置</button>
   </fieldset></form><hr/>{children}
  </details>
 </>;
}
