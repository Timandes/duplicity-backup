import React,{useState,useRef} from 'react';
export function ExecutionForm({task,disabled=false,allowReplace=true,onSave,onCancel,onDirty=()=>{}}){
 const expectedRevision=useRef(task.revision);
 const [draft,setDraft]=useState(()=>({...task.execution??{timeoutSeconds:21600,overlapPolicy:'skip'}}));
 function change(patch){setDraft(d=>({...d,...patch}));onDirty();}
 return <form aria-label="执行设置" onSubmit={e=>{e.preventDefault();onSave(draft,expectedRevision.current);}}><fieldset disabled={disabled}>
 <label>超时上限（秒）<input name="timeoutSeconds" type="number" required min="1" step="1" value={draft.timeoutSeconds} onChange={e=>change({timeoutSeconds:Number(e.target.value)})}/><span className="hint">默认 21600 秒（6 小时）；超时会停止执行并等待子进程清理。</span></label>
 <label>前一个执行尚未结束时<select name="overlapPolicy" value={draft.overlapPolicy} onChange={e=>change({overlapPolicy:e.target.value})}><option value="skip">跳过本次（skip）</option><option value="replace" disabled={!allowReplace}>立即停止前一个，再启动本次（replace）</option></select><span className="hint">手动与定时共用；确认旧进程退出后才能启动新操作。</span></label>
 <label>固定执行身份<input readOnly value={task.executionUid==null?'首次手动运行或启用定时时固定':`UID ${task.executionUid}`}/><span className="hint">默认可信创建者；发起者另记审计，不改变任务身份。</span></label>
 <div className="panel-footer"><button type="button" onClick={onCancel}>取消</button><button className="primary">保存执行设置</button></div></fieldset></form>;
}
