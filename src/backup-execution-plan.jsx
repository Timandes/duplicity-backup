import React,{useEffect,useState} from 'react';
import {requestFor,message} from './backup-api.mjs';
export function ExecutionPlanPreview({task,instance,onIdentityError}){
 const [plan,setPlan]=useState(null),[error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();setPlan(null);setError('');
  requestFor(instance)('tasks/'+task.id+'/execution-plan',{method:'POST',body:{expectedRevision:task.revision},signal:controller.signal})
   .then(result=>{if(!controller.signal.aborted)setPlan(result);})
   .catch(e=>{if(!controller.signal.aborted){setError(e.code??'transport_failed');if(e.code==='configuration_instance_changed')onIdentityError?.(e.code);}});
  return()=>controller.abort();
 },[task.id,task.revision,instance]);
 if(error)return <p className="note warning" role="alert">{message(error)}</p>;
 if(!plan)return <p role="status">正在检查执行方式…</p>;
 return <div className="summary"><p>{plan.mode==='native-backup'?(plan.resources[0]?.access==='bounded-control'?'采集分类配置并写入备份仓库':'直接读取原目录并写入备份仓库'):plan.mode==='native-restore'?'直接恢复到目标新目录':plan.mode==='native-control-restore'?'核对预览后恢复选定的 OpenWrt 配置类别':plan.mode==='tree-copy'?'从来源直接写入目标新目录':'边读取、边处理、边写入目标'}</p>
  <ol>{plan.steps.map((step,i)=><li key={i}>{step.program} · {step.type}{step.direction?' · '+step.direction:''}</li>)}</ol>
  <p className="caption">不会复制来源或保存处理步骤之间的完整文件。引擎可能生成必要的临时分卷和签名缓存。</p>
  <details><summary>命令与资源详情</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(plan,null,2)}</pre></details>
 </div>;
}
