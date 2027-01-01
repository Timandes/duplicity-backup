import React,{useState} from 'react';
import {Time,ErrorBox} from './backup-ui.jsx';
export const scheduleLabel=s=>!s?.enabled?'手动':s.mode==='cron'?`Cron · ${s.timeZone}`:`${{daily:'每日',weekly:'每周',monthly:'每月'}[s.simple?.frequency]} ${s.simple?.time} · ${s.timeZone}`;
export function RetentionForm({task,generationId,file=false,onSave,onPreview,onClean,onDirty,onCancel,busy}){
 const counted=file?'files':'chains',historical=generationId!==task.generationId;
 const [policy,setPolicy]=useState(historical?{mode:'all'}:task.retention??{mode:'all'});
 const [preview,setPreview]=useState(null),[page,setPage]=useState(0),[error,setError]=useState(''),[previewing,setPreviewing]=useState(false);
 const change=value=>{setPolicy(value);setPreview(null);setPage(0);setError('');onDirty();};
 const entries=preview?.points??[],deleted=new Set(file?preview?.files.map(f=>f.artifactId):preview?.chains.flatMap(c=>c.points));
 async function inspect(){
  setError('');setPreviewing(true);setPreview(null);
  try{setPreview(await onPreview({retention:policy,generationId}));setPage(0);}
  catch(e){setError(e.code);}finally{setPreviewing(false);}
 }
 return <><form aria-label="保留策略" onSubmit={e=>{e.preventDefault();if(!historical)onSave(policy);}}>
  <fieldset disabled={busy||previewing}>
   <label>保留规则<select aria-label="保留规则" value={policy.mode} onChange={e=>change(e.target.value==='all'?{mode:'all'}:e.target.value===counted?{mode:counted,count:2}:{mode:'age',age:'1M'})}>
    <option value="all">保留全部</option><option value={counted}>{file?'保留最近 N 个文件':'保留最近 N 条完整链'}</option><option value="age">按年龄清理{file?'旧文件':'旧链'}</option>
   </select></label>
   {policy.mode===counted&&<label>{file?'文件数量':'完整链数量'}<input type="number" required min="1" max="2147483647" value={policy.count} onChange={e=>change({mode:counted,count:Number(e.target.value)})}/></label>}
   {policy.mode==='age'&&<label>年龄<input aria-label="清理年龄" required pattern="[1-9][0-9]{0,2}[DWMY]" value={policy.age} onChange={e=>change({mode:'age',age:e.target.value})}/><span className="hint">例如 30D、4W、3M、1Y。</span></label>}
   <div className="note">{file?'最新文件始终保留。':'一条完整链包含一次全量和其后的增量。当前活动链始终保留。'}{historical?'仅预览和清理所选历史代次，不更改任务策略。':'保存仅影响今后成功执行后的清理。'}</div>
   <div className="panel-footer"><button type="button" onClick={onCancel}>取消</button><button type="button" onClick={inspect}>预览清理</button>{!historical&&<button className="primary">保存保留策略</button>}</div>
  </fieldset></form><ErrorBox code={error}/>
  {preview&&<section aria-label={file?'文件清理预览':'链清理预览'}><h3>只读预览</h3><p>代次：{preview.generationId}</p>
   <p>删除 {file?preview.deleteCount+' 个文件':preview.chains.length+' 条旧链、'+preview.deleteCount+' 个恢复点'}，其余保留。</p>
   <table className="table"><thead><tr><th>恢复点（本地时间）</th><th>决定</th></tr></thead><tbody>{entries.slice(page*20,page*20+20).map(p=><tr key={p.id??p.artifactId}>
    <td><Time value={p.time??p.completedAt}/><small>{p.id??p.fileName}</small>{!file&&<small>链：{p.chain}</small>}</td>
    <td>{deleted.has(p.id??p.artifactId)?file?'删除文件':'删除整链':'保留'}</td>
   </tr>)}</tbody></table>
   <div className="actions"><button disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button><span>{page+1} / {Math.max(1,Math.ceil(entries.length/20))}</span><button disabled={(page+1)*20>=entries.length} onClick={()=>setPage(n=>n+1)}>下一页</button></div>
   {preview.deleteCount>0&&<details><summary>立即清理这些旧{file?'文件':'备份链'}</summary><p className="note warning">将永久删除以上{file?'文件':'整链及其全部增量'}。当前预览只对所选代次有效，确认时重新核对远端。</p><button className="danger" disabled={busy} onClick={()=>onClean(preview.token)}>确认删除预览中的{file?'文件':'旧链'}</button></details>}
  </section>}
 </>;
}
export function ConcurrencyForm({settings,instance,draft,onChange,onSave,busy}){
 const stale=!!draft&&draft.instance!==instance;
 const value=draft?.value??settings.scheduledConcurrency;
 return <form onSubmit={e=>{e.preventDefault();if(!busy&&!stale)onSave({scheduledConcurrency:value});}}>
  <label>定时执行并发<input aria-label="定时执行并发" type="number" min="1" max="8" required disabled={busy||stale} value={value}
   onChange={e=>onChange({value:Number(e.target.value),instance})}/></label>
  <p>默认 2，允许 1–8。手动执行不占此配额，同仓库仍互斥。</p>
  {stale&&<p className="note warning">配置已切换，请重新核对并发设置。<button type="button" disabled={busy} onClick={()=>onChange(null)}>放弃旧并发设置</button></p>}
  <button disabled={busy||stale}>保存调度设置</button>
 </form>;
}
