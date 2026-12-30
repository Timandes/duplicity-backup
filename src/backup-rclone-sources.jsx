import React,{useEffect,useState} from 'react';
import {ErrorBox} from './backup-ui.jsx';

export function RclonePersonalSource({onDiscover,onSelect,busy}){
 const [personal,setPersonal]=useState(null),[error,setError]=useState(''),[checking,setChecking]=useState(true),[id,setId]=useState('standard');
 function choose(item){setId(item?.id??'standard');onSelect(item?.state==='ready'?{id:item.id,path:item.path}:null);}
 function found(result){setPersonal(result);choose(result.sources.find(s=>s.state==='ready'));}
 async function discover(){setChecking(true);setError('');onSelect(null);try{found(await onDiscover());}catch(e){setError(e.code??'personal_rclone_unavailable');}finally{setChecking(false);}}
 useEffect(()=>{let active=true;onDiscover().then(result=>{if(active)found(result);}).catch(e=>{if(active)setError(e.code??'personal_rclone_unavailable');}).finally(()=>{if(active)setChecking(false);});return()=>{active=false;};},[]);
 return <section aria-label="当前用户个人配置">
   <h3>当前用户的个人配置</h3>
   <p className="caption">自动定位当前飞牛登录用户的标准配置位置。点击预览后读取，原文件和权限不变。</p>
   {checking?<p role="status">正在查找个人配置…</p>:personal?.available===false?<p className="note">当前运行环境不支持读取个人配置，请切换到粘贴文本、上传文件或 NAS 文件。</p>:error?<ErrorBox code={error}/>:<>
    <div className="rclone-source-list">
     {personal?.sources.map(item=><label className={'rclone-source-option'+(item.state!=='ready'?' is-unavailable':id===item.id?' is-selected':'')} key={item.id}>
      <input type="radio" name="personal-config" aria-label={item.id==='standard'?'标准个人配置':'旧版个人配置'} checked={id===item.id} disabled={busy||item.state!=='ready'} onChange={()=>choose(item)}/>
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
   {personal?.available!==false&&<button type="button" className="link" disabled={busy||checking} onClick={discover}>↻ 重新查找</button>}
  </section>;
}
