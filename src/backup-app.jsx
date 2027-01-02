import {ExecutionPlanPreview} from './backup-execution-plan.jsx';
import {ScheduleForm} from './backup-schedule-form.jsx';
import {ExecutionForm} from './backup-execution-form.jsx';
import {RetentionForm,ConcurrencyForm,scheduleLabel} from './backup-automation.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {DefinitionWorkspace,DefinitionForm,describe,recipe} from './backup-definitions.jsx';
import {ExportForm,ImportForm,createExport,pendingImport,rememberImport,applyImport} from './backup-config.jsx';
import {requestFor,message,downloadArtifact,createRestore} from './backup-api.mjs';
import {Panel,DiscardDialog,useNarrow,HeaderLinks,Time,Badge,ErrorBox,Empty,Limits,TaskSummary,RunDetail,targetLocation,targetLabel,sourceLabel,taskKind,readiness} from './backup-ui.jsx';
import {TargetForm,TaskForm,RestoreForm} from './backup-panels.jsx';
import {TargetWorkspace,RunList,StatusWorkspace} from './backup-workspaces.jsx';
import {RcloneWorkspace,RcloneRemoteForm,RcloneImportForm,RcloneDelete,RcloneConnectionTest} from './backup-rclone.jsx';
import {isOpenWrt} from '../backup-openwrt-model.mjs';
import {OpenWrtRestoreExecution} from './backup-openwrt.jsx';
import './backup-app.css';
const titles={tasks:'备份任务',sources:'来源',processors:'处理器',targets:'备份目标',points:'恢复点与恢复',status:'设置'};
const adminErrors=new Set(['administrator_required','invalid_gateway_identity']);
export function BackupApp(){
 const [selection,setSelection]=useState({}),[maintenance,setMaintenance]=useState(pendingImport);
 const [concurrency,setConcurrency]=useState(null);
 const [filter,setFilter]=useState('all'),[settings,setSettings]=useState({scheduledConcurrency:2});
 const [data,setData]=useState({tasks:[],targets:[],sources:[],processors:[],shares:[],status:null}),[page,setPage]=useState('tasks'),[selected,setSelected]=useState(''),[selectedTarget,setSelectedTarget]=useState(''),[selectedRemote,setSelectedRemote]=useState('');
 const [panel,setPanel]=useState(null),[dirty,setDirty]=useState(false),[discard,setDiscard]=useState(false),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[loadError,setLoadError]=useState(''),[denied,setDenied]=useState(''),[shareError,setShareError]=useState(''),[error,setError]=useState(''),[panelError,setPanelError]=useState(''),[notice,setNotice]=useState('');
 const [tab,setTab]=useState('overview'),[runs,setRuns]=useState([]),[historyLoading,setHistoryLoading]=useState(false),[historyError,setHistoryError]=useState(''),[generations,setGenerations]=useState([]),[generation,setGeneration]=useState(''),[points,setPoints]=useState(null),[detailsVersion,setDetailsVersion]=useState(0);
 const pending=useRef(null),alive=useRef(true),sequence=useRef(0),lock=useRef(false),state=useRef({});state.current={data,selected,panel,dirty,filter,page,maintenance};
 const instance=panel?.instance??data.status?.configurationInstance;
 const request=requestFor(instance);
 const narrow=useNarrow(),task=data.tasks.find(t=>t.id===selected),target=data.targets.find(t=>t.id===task?.targetId),panelTask=panel?.task??task;
 const visibleTasks=data.tasks.filter(t=>filter==='all'||t.type===filter);
 const running=data.tasks.some(t=>t.activeRuns?.length);
 const processor=data.processors.find(p=>p.id===task?.processorId);
 const historyTarget=generations.find(g=>g.id===generation)?.targetSnapshot??target;
 const interactionDisabled=!!busy||loading||!!maintenance,disabled=interactionDisabled||!!data.status?.readOnly,restricted=!!loadError||!!denied;
 const runError=readiness(task,data),fileDisabled=disabled||!!runError;
 const pointTasks=data.tasks.filter(t=>t.type!=='restore');
 const canList=t=>['file','duplicity'].includes(t?.type);
 const remoteDisabled=disabled||!task||!canList(historyTarget)||historyLoading||!!historyError;
 function identityError(code){if(!adminErrors.has(code))return false;sequence.current++;setDenied(code);setConcurrency(null);setMaintenance(null);setData({tasks:[],targets:[],sources:[],processors:[],shares:[],status:null});setSelected('');setPanel(null);setDirty(false);setPoints(null);setRuns([]);setGenerations([]);setNotice('');setDiscard(false);pending.current=null;setLoading(false);return true;}
 function observeMaintenance(){
  // Drop confirmations and queued transitions, but keep the dirty React tree
  // (including uncontrolled fields) mounted until the new catalog is available.
  pending.current=null;setDiscard(false);setNotice('');
  if(!state.current.dirty||state.current.panel?.kind==='backup'){
   setPanel(null);setDirty(false);setPanelError('');
  }
  setMaintenance(previous=>previous??pendingImport()??'observing');
 }
 async function refresh({announce=false,ownChange=false,resuming=false,retry=true,committed=false}={}){
  const token=++sequence.current;
  try{
   const status=await request('status');
   if(!alive.current||token!==sequence.current)return null;
   if(status.maintenance){observeMaintenance();return null;}
   const read=requestFor(status.configurationInstance);
   const result=await Promise.allSettled(['tasks','targets','shares','rclone/remotes','sources','processors','settings'].map(path=>read(path)));
   if(!alive.current||token!==sequence.current)return null;
   for(const r of result)if(r.status==='rejected'&&identityError(r.reason.code))return null;
   // Even optional reads must not let a mixed-instance response
   // through. Re-read bootstrap and the entire catalog together once.
   const conflict=result.find(r=>r.status==='rejected'&&['configuration_instance_changed','maintenance_active'].includes(r.reason.code));
   if(conflict){
    if(retry&&conflict.reason.code==='configuration_instance_changed')return refresh({announce,ownChange,resuming,retry:false,committed});
    throw conflict.reason;
   }
   for(const i of [0,1,3,4,5,6])if(result[i].status==='rejected')throw result[i].reason;
   const [tasks,targets]=result.slice(0,2).map(r=>r.value),shares=result[2].status==='fulfilled'?result[2].value:[];
   setSettings(result[6].value);
   const fresh={status,tasks,targets,shares,rclone:result[3].value,sources:result[4].value,processors:result[5].value},previous=state.current;
   const oldTask=previous.data.tasks.find(t=>t.id===previous.selected),freshTask=tasks.find(t=>t.id===previous.selected);
   const oldTarget=previous.data.targets.find(t=>t.id===previous.panel?.target?.id),freshTarget=targets.find(t=>t.id===previous.panel?.target?.id);
   const replaced=previous.data.status&&previous.data.status.configurationInstance!==status.configurationInstance;
   if(replaced){
    pending.current=null;setDiscard(false);setPoints(null);setRuns([]);setGenerations([]);setGeneration('');setPanelError('');
    if(previous.dirty&&previous.panel){
     setPanel(value=>value&&{...value,reviewAfterImport:true,snapshot:value.snapshot??previous.data});
    }else{setPanel(null);setDirty(false);}
    setNotice(message('configuration_instance_changed'));
   }else if(!ownChange&&(oldTask&&oldTask.revision!==freshTask?.revision||oldTarget&&oldTarget.revision!==freshTarget?.revision||previous.panel?.kind.startsWith('remote-')&&previous.data.rclone?.revision!==fresh.rclone.revision)){
    if(previous.dirty){setNotice('配置已更新；未保存草稿保留，提交时仍校验原版本。');}else{setPanel(null);setDirty(false);setDiscard(false);pending.current=null;setPoints(null);setGeneration('');setNotice(previous.panel?.kind.startsWith('remote-')?'rclone 配置已更新，请重新打开操作。':'任务配置已更新，请重新打开操作。');}
   }else if(previous.panel?.kind==='backup'&&(previous.panel.task.id!==freshTask?.id||previous.panel.task.revision!==freshTask?.revision||readiness(freshTask,fresh))){
    setPanel(null);setDirty(false);setPoints(null);setNotice('所选任务当前无法执行，操作已关闭。');
   }else if(announce)setNotice('已刷新共享授权与任务状态。');
   const choices=previous.page==='tasks'&&previous.filter!=='all'?tasks.filter(t=>t.type===previous.filter):previous.page==='points'?tasks.filter(t=>t.type!=='restore'):tasks;
   setData(fresh);setDetailsVersion(v=>v+1);setSelected(old=>choices.some(t=>t.id===old)?old:choices[0]?.id??'');setSelectedTarget(old=>targets.some(t=>t.id===old)?old:targets[0]?.id??'');setShareError(result[2].status==='rejected'?result[2].reason.code:'');setLoadError('');setDenied('');setError('');return fresh;
  }catch(e){if(alive.current&&token===sequence.current&&!identityError(e.code)){if(e.code==='maintenance_active'){observeMaintenance();}else if(resuming){throw e;}else if(committed){setNotice('操作已提交，但状态刷新失败。请刷新后核对结果，勿重复提交。');}else if(state.current.dirty){setNotice('状态刷新失败，未保存草稿保留。'+message(e.code??'transport_failed'));}else{setLoadError(e.code??'transport_failed');setPanel(null);setDirty(false);setPoints(null);}}return null;}
  finally{if(alive.current&&token===sequence.current)setLoading(false);}
 }
 useEffect(()=>{
  alive.current=true;
  if(!maintenance)request('config/import/status').then(({operation})=>{
   if(!alive.current)return;
   if(operation?.state==='running')setMaintenance(operation.operationId);
   else refresh();
  }).catch(e=>{if(alive.current&&!identityError(e.code))refresh();});
  return()=>{alive.current=false;sequence.current++;};
 },[]);
 useEffect(()=>{
  if(!maintenance)return;
  let current=true,timer;
  async function poll(){
   try{
    const {operation}=await request('config/import/status');
    if(!current)return;
    if(operation?.state==='running'||(await request('status')).maintenance){
     if(current)timer=setTimeout(poll,750);
     return;
    }
    if(!current)return;
    const fresh=await refresh({ownChange:true,resuming:true});
    if(!current)return;
    if(!fresh){timer=setTimeout(poll,750);return;}
    rememberImport(null);setMaintenance(null);setPoints(null);setGeneration('');
    if(state.current.dirty){
     setPanel(value=>value&&{...value,reviewAfterImport:true});
    }else if(operation?.operationId===maintenance){
     if(operation.state==='succeeded')setNotice('配置已导入，请核对后重新启用计划。');
     else setError(operation.detail??'configuration_restore_failed');
    }else setNotice('已重新读取当前配置，请核对导入结果。');
   }catch(e){
    if(!current||identityError(e.code))return;
    if(e.code==='storage_unavailable'&&!state.current.dirty){setMaintenance(null);rememberImport(null);setLoadError(e.code);setLoading(false);return;}
    timer=setTimeout(poll,1500);
   }
  }
  poll();return()=>{current=false;clearTimeout(timer);};
 },[maintenance]);
 useEffect(()=>{
  let current=true;setRuns([]);setGenerations([]);setHistoryError('');if(!task||restricted){setHistoryLoading(false);return;}
  const read=requestFor(data.status.configurationInstance);
  setHistoryLoading(true);Promise.all([read('tasks/'+task.id+'/runs'),read('tasks/'+task.id+'/generations')]).then(([r,g])=>{if(current&&alive.current){setRuns(r);setGenerations(g);setGeneration(prev=>g.some(x=>x.id===prev)?prev:task.generationId);}}).catch(e=>{if(current&&alive.current&&!identityError(e.code))setHistoryError(e.code);}).finally(()=>{if(current&&alive.current)setHistoryLoading(false);});return()=>{current=false;};
 },[task?.id,task?.revision,detailsVersion,restricted]);
 useEffect(()=>{if(!dirty)return;const leave=e=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave);},[dirty]);
 useEffect(()=>{if(!running||maintenance)return;const timer=setInterval(()=>{if(!busy){refresh();return;}request('status').then(status=>{if(alive.current)setData(d=>d.status?.configurationInstance===status.configurationInstance?{...d,status}:d);}).catch(e=>identityError(e.code));},2000);return()=>clearInterval(timer);},[busy,data.status?.busy,running,maintenance]);
 function transition(fn){if(interactionDisabled)return;if(dirty){pending.current=fn;setDiscard(true);}else fn();}
 const close=()=>transition(()=>{setPanel(null);setDirty(false);setPanelError('');});
 function navigate(id){transition(()=>{if(id==='points'&&(!task||task.type==='restore')){setSelected(pointTasks[0]?.id??'');setGeneration('');setPoints(null);}if(id==='tasks')setFilter('all');setPage(id);setPanel(null);setDirty(false);setPanelError('');setNotice('');});}
 function open(kind,extra={}){transition(()=>{setPanel({kind,instance:data.status.configurationInstance,rcloneRevision:data.rclone?.revision,...(['schedule','execution','retention'].includes(kind)?{task,generationId:generation||task?.generationId}:{}),...extra});setDirty(false);setPanelError('');setNotice('');});}
 function choose(id,nextPage){transition(()=>{setSelected(id);setPoints(null);setGeneration('');setPanel(null);setDirty(false);setTab('overview');setPanelError('');setNotice('');if(nextPage){setFilter('all');setPage(nextPage);}});}
 async function action(path,method,body,done,{onError,mode='submit'}={}){
  // A catalog action can follow a confirmed discard in the same render.
  // Only that new action uses the displayed catalog instead of the old form.
  const catalog=mode==='catalog';
  if(lock.current||state.current.maintenance||(!catalog&&panel?.reviewAfterImport))return;
  const origin=catalog?data.status.configurationInstance:instance;
  const send=requestFor(origin);
  lock.current=true;setBusy(true);setPanelError('');setError('');setNotice('');
  try{
   const result=typeof path==='function'?await path(send):await send(path,{method,body});
   if(!alive.current)return;
   // A failed or superseded readback cannot make a successful write retryable.
   const committed=mode==='submit';
   if(committed){setDirty(false);setPanel(null);}
   const fresh=await refresh({ownChange:true,committed});
   if(fresh?.status.configurationInstance===origin)done?.(result,fresh);
  }
  catch(e){if(alive.current&&!identityError(e.code)){if(['task_changed','target_changed','task_not_found','target_not_found','rclone_changed'].includes(e.code))await refresh();else await refresh({ownChange:true});if(e.code==='configuration_instance_changed')setNotice(message(e.code));else if(onError)onError(e);else if(state.current.panel)setPanelError(e.code??'transport_failed');else setError(e.code??'transport_failed');}}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 function operation(subject,kind,body={}){
  const current=state.current;
  const latest=current.data.tasks.find(t=>t.id===current.selected);
  if(current.maintenance||!latest||latest.id!==subject.id||latest.revision!==subject.revision||latest.generationId!==subject.generationId){
   setPanel(null);setNotice('任务配置已更新，请重新确认。');return;
  }
  action('tasks/'+subject.id+'/'+kind,'POST',{expectedRevision:subject.revision,...body},result=>{
   setPanel(null);
   if(kind==='points'){
    setPoints(result.points);setNotice(result.points.length?'已读取恢复点':'查询成功，此仓库代次暂无恢复点。');
   }else{
    setNotice('执行已受理，可离开页面；请在运行记录查看最终结果。');setTab('runs');
   }
  },{mode:kind==='points'?'catalog':'submit'});
 }
 async function browseRemote(remote,body,signal){
  try{return await request('rclone/remotes/'+encodeURIComponent(remote)+'/directories',{method:'POST',body,signal});}
  catch(error){if(!signal.aborted&&alive.current){identityError(error.code);if(error.code==='rclone_changed'){try{const config=await request('rclone/remotes',{signal});if(alive.current&&!signal.aborted)setData(data=>data.status?.configurationInstance===instance?{...data,rclone:config}:data);}catch(refreshError){identityError(refreshError.code);}}}throw error;}
 }
 async function validateRemote(remote,expectedRevision,signal){
  try{const config=await request('rclone/remotes',{signal});if(signal.aborted||!alive.current)throw new DOMException('Aborted','AbortError');const selected=config.remotes.find(item=>item.name===remote);if(config.revision!==expectedRevision||!selected?.ready){setData(data=>data.status?.configurationInstance===instance?{...data,rclone:config}:data);const code=!selected?'rclone_remote_missing':!selected.ready?'rclone_not_ready':'rclone_changed';throw Object.assign(Error(),{code});}return {revision:config.revision};}
  catch(error){if(!signal.aborted&&alive.current)identityError(error.code);throw error;}
 }
 function testSource(item){transition(()=>{setPanel({kind:'source-testing',item});setDirty(false);setPanelError('');setNotice('');action('sources/'+item.id+'/test','POST',{expectedRevision:item.revision},result=>setPanel({kind:'source-test-result',item,result}),{mode:'catalog',onError:e=>setPanel({kind:'source-test-result',item,code:e.code})});});}
 function testTarget(item){transition(()=>{setPanel({kind:'target-testing',target:item});setDirty(false);setPanelError('');setNotice('');action('targets/'+item.id+'/test','POST',{expectedRevision:item.revision},()=>setPanel({kind:'target-test-result',target:item}),{mode:'catalog',onError:e=>setPanel({kind:'target-test-result',target:item,code:e.code})});});}
 async function importConfiguration(token){
  if(lock.current)return;
  lock.current=true;setBusy(true);setPanelError('');setNotice('');
  try{
   const id=await applyImport(request,token);
   if(!alive.current)return;
   sequence.current++;setPanel(null);setDirty(false);setMaintenance(id);
  }catch(e){
   if(alive.current&&!identityError(e.code)){
    if(e.code==='configuration_instance_changed')await refresh();
    else setPanelError(e.code);
   }
  }
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 function exportConfiguration(fields){
  action(async()=>{
   const created=await createExport(request,data,fields);
   if(fields.targetId)return {created};
   try{
    await request('tasks/'+created.id+'/execute',{method:'POST',body:{expectedRevision:created.revision}});
    return {created};
   }catch(error){return {created,error};}
  },null,null,({created,error})=>{
   setSelected(created.id);setPage('tasks');setFilter('all');setPoints(null);setGeneration('');
   setTab(fields.targetId?'overview':'runs');
   setPanel(fields.targetId?{kind:'schedule',task:created,instance}:null);
   if(error){if(!identityError(error.code))setError(error.code);}
   else setNotice(fields.targetId?'已创建导出任务，请设置执行计划。':'任务已受理，完成后请在运行记录中下载文件。');
  });
 }
 function taskDetails(){
  if(!task)return null;
  return <section className="card"><div className="section-head"><h3>{task.name}</h3>
   <div className="actions"><button className="small" disabled={disabled} onClick={()=>open('execution-plan',{task})}>查看执行计划</button><button className="small danger" disabled={disabled||historyLoading||!!historyError} onClick={()=>open('delete-task',{task})}>删除任务</button>
    {task.type!=='restore'&&<button className="small" disabled={disabled} onClick={()=>open('task-edit',{task})}>编辑任务</button>}</div></div>
   <div className="tabs" role="tablist" aria-label="任务详情">{[['overview','任务概览'],['runs','运行记录']].map(([id,label])=><button role="tab" aria-selected={tab===id} key={id} className={tab===id?'active':''} onClick={()=>setTab(id)}>{label}</button>)}</div>
   <div className="detail">{tab==='runs'?<RunList runs={runs} loading={historyLoading} error={historyError} disabled={disabled}
    onDownload={result=>transition(()=>action(send=>downloadArtifact(send,result),null,null,null,{mode:'catalog'}))} onSelect={run=>open('run',{run})} onDelete={run=>open('delete-run',{run})}/>:<>
    <dl className="kv"><dt>任务类型</dt><dd>{taskKind(task.type)}</dd><dt>来源</dt><dd>{sourceLabel(task,data.sources)}</dd>
    <dt>处理器</dt><dd>{processor?.name} · {describe(processor,data)}</dd>
    <dt>备份目标</dt><dd>{targetLabel(target,data.shares)}</dd>
    <dt>最近结果</dt><dd><Badge state={task.state}/> <Time value={task.lastRun?.finishedAt??task.lastRun?.startedAt}/>{task.lastRun?.detail&&<p>{message(task.lastRun.detail)}</p>}{task.lastRun?.retention?.state==='warning'&&<p className="note warning">备份已成功，保留清理结果待核对，不会自动重试。</p>}</dd></dl>
    {runError&&<p className="note warning">{message(runError)}</p>}
    <div className="actions">{task.type!=='restore'&&<button disabled={disabled} onClick={()=>navigate('points')}>查看恢复点</button>}<button className="quiet" onClick={()=>setTab('runs')}>查看运行记录</button></div>
    <div className="schedule-row"><span>执行计划：{scheduleLabel(task.schedule)}<small>下次：<Time value={task.nextRunAt}/></small></span>
    {!isOpenWrt(target?.type)&&(target?.type!=='download'||task.schedule?.enabled)&&<button className="link" disabled={disabled} onClick={()=>open('schedule')}>定时设置</button>}
    <button className="link" disabled={disabled} onClick={()=>open('execution')}>执行设置</button>
    {canList(target)&&<button className="link" disabled={disabled} onClick={()=>open('retention',{task,generationId:task.generationId,target})}>保留策略</button>}</div>
   </>}</div></section>;
 }
 function tasksPage(){
  return <><div className="toolbar"><button aria-label="新建任务" className="primary" disabled={disabled} onClick={()=>open('task-new')}>＋ 新建任务</button>
   <button disabled={fileDisabled} onClick={()=>open('backup',{task})}>{task?.type==='export-config'?'立即导出':task?.type==='restore'?'立即恢复':'立即备份'}</button>
   <select aria-label="任务类型筛选" value={filter} onChange={e=>{
    const type=e.target.value;
    transition(()=>{
     setFilter(type);setPanel(null);setDirty(false);
     if(type!=='all'&&type!==task?.type){setSelected(data.tasks.find(t=>t.type===type)?.id??'');setPoints(null);setGeneration('');setTab('overview');}
     else if(!task)setSelected(data.tasks[0]?.id??'');
    });
   }}><option value="all">全部任务</option><option value="backup">备份任务</option><option value="restore">恢复任务</option><option value="export-config">导出配置</option></select>
   <span className="count">{visibleTasks.length} 个任务</span><button className="quiet small" disabled={interactionDisabled} onClick={()=>refresh({announce:true})}>刷新共享与任务</button></div>
   {!data.tasks.length?<Empty title="创建第一个备份任务" text="先保存来源、处理器和备份目标，再创建任务。也可前往设置导出或导入配置。"/>:!visibleTasks.length?<Empty title="没有符合筛选条件的任务" text="可选择其他任务类型查看。"/>:<>
   <section className="card"><table className="table" aria-label="备份任务列表"><thead><tr><th>任务 / 来源</th><th className="target-col">备份目标</th><th>计划</th><th>最近结果</th></tr></thead>
   <tbody>{visibleTasks.map(t=>{
    const destination=data.targets.find(a=>a.id===t.targetId);
    return <tr key={t.id} className={'selectable-row '+(selected===t.id?'selected':'')} aria-selected={selected===t.id} aria-disabled={interactionDisabled} onClick={()=>choose(t.id)}>
     <td><button className="task-link" onClick={e=>{e.stopPropagation();choose(t.id);}} disabled={interactionDisabled}>{t.name}</button><small>{taskKind(t.type)} · {sourceLabel(t,data.sources)}</small></td>
     <td className="target-col">{destination?.name??'目标不可用'}{destination?.name!==targetLocation(destination,data.shares)&&<small>{targetLocation(destination,data.shares)}</small>}</td>
     <td><span className="caption">{scheduleLabel(t.schedule)}</span><small><Time value={t.nextRunAt}/></small></td>
     <td><Badge state={t.state}/>{t.lastRun?.retention?.state==='warning'&&<small className="caption warning">备份成功 · 清理待核对</small>}<small><Time value={t.lastRun?.finishedAt??t.lastRun?.startedAt}/></small></td>
    </tr>;
   })}</tbody></table></section>{taskDetails()}</>}</>;
 }
 function pointsPage(){
  if(!task||task.type==='restore')return <Empty title="还没有备份任务" text="先创建任务并完成备份，再查看恢复点。"><button onClick={()=>navigate('tasks')}>前往备份任务</button></Empty>;
  const read=()=>transition(()=>{setDirty(false);setPanel({kind:'points-reading'});setPoints(null);operation(task,'points',{generationId:generation||task.generationId});});
  const files=historyTarget?.type==='file';
  return <><div className="snapshot-title"><label>备份任务<select aria-label="恢复点任务" value={selected} disabled={disabled} onChange={e=>choose(e.target.value)}>{pointTasks.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
   <button disabled={remoteDisabled} onClick={read}>{points===null?'读取恢复点':'刷新恢复点'}</button></div>
   <label>仓库代次<select aria-label="仓库代次" value={generation||task.generationId} disabled={disabled||historyLoading||!!historyError} onChange={e=>{const value=e.target.value;transition(()=>{setGeneration(value);setPoints(null);setPanel(null);setDirty(false);});}}>{generations.map(g=><option key={g.id} value={g.id}>{g.id===task.generationId?'当前':'历史'} · {new Date(g.createdAt).toLocaleString('zh-CN',{})} · {targetLocation(g.targetSnapshot,data.shares)}</option>)}</select></label>
   <ErrorBox code={historyError}/>
   {!canList(historyTarget)?<Empty title="此代次不提供恢复点" text="请选择独立文件或 Duplicity 仓库代次。"/>:points===null?
    <Empty title="读取此任务的恢复点" text={files?'列出此代次已发布的文件。':'使用所选仓库代次保存的凭据查询完整备份链。'}><button className="primary" disabled={remoteDisabled} onClick={read}>读取任务恢复点</button></Empty>
    :!points.length?<Empty title="此仓库代次还没有恢复点" text="已成功查询远端，当前仓库代次没有可用恢复点。"/>:
    <section className="card"><table className="table" aria-label="任务恢复点"><thead><tr><th>恢复点时间</th><th>{files?'文件':'类型 / 备份链'}</th><th/></tr></thead>
     <tbody>{points.map(point=><tr key={point.id??point.artifactId}><td><b><Time value={point.time??point.completedAt}/></b><small>{point.id??point.artifactId}</small></td>
      {files?<><td>{point.fileName}</td><td>{point.size} 字节</td></>:<><td>{point.type==='full'?'全量':'增量'}<small>{point.chain}</small></td>
      <td><button className="restore-action" disabled={disabled||!data.shares.some(s=>s.writable)&&!isOpenWrt(generations.find(g=>g.id===(generation||task.generationId))?.sourcesSnapshot[0]?.source.type)} onClick={()=>open('restore',{point,task,taskId:task.id,generationId:generation||task.generationId})}>{isOpenWrt(generations.find(g=>g.id===(generation||task.generationId))?.sourcesSnapshot[0]?.source.type)?'恢复…':'恢复到新目录'}</button></td></>}
     </tr>)}</tbody></table></section>}
   {canList(historyTarget)&&<button disabled={remoteDisabled} onClick={()=>open('retention',{target:historyTarget,generationId:generation||task.generationId})}>保留策略</button>}
   {!files&&<p className="caption">仅恢复到新目录，不覆盖已有内容。</p>}</>;
 }
 function panelBody(){
  const onDirty=()=>{setDirty(true);setPanelError('');};
  const {collection,item}=panel;
  const data=panel.snapshot??state.current.data;
  if(panel.kind==='config-export')return <ExportForm data={data} onDirty={onDirty} onCancel={close} onSave={exportConfiguration} onSelect={id=>choose(id,'tasks')}/>;
  if(panel.kind==='config-import')return <ImportForm onDirty={onDirty} onCancel={close} onApply={importConfiguration} onPreview={(submit,done)=>action(submit,null,null,value=>{done(value);setDirty(true);},{mode:'keep'})}/>;
  if(panel.kind==='definition-delete')return <>
   <h3>{item.name}</h3><p>删除此定义不会移除用户文件。仍被任务或处理链引用的定义无法删除。</p>
   <div className="panel-footer"><button onClick={close}>取消</button>
    <button className="danger" onClick={()=>action(collection+'/'+item.id,'DELETE',{expectedRevision:item.revision},()=>{setPanel(null);setNotice('已删除定义。');})}>确认删除</button></div>
  </>;
  if(collection)return <DefinitionForm {...{collection,item,data,busy,onDirty}} onCancel={close} onSave={body=>action(collection+(item?'/'+item.id:''),item?'PUT':'POST',body,result=>{
   setSelection({...selection,[collection]:result.id});setPanel(null);setNotice(collection==='sources'?'来源已保存。':'处理器已保存。');
  })}/>;
  const remoteConfig=data.rclone??{remotes:[]},currentRemote=panel.remote??remoteConfig.remotes.find(r=>r.name===panel.remote?.name);
  if(panel.kind==='remote-test')return <RcloneConnectionTest remote={currentRemote} revision={panel.rcloneRevision} busy={busy} onCancel={close} onTest={async(body,signal)=>{try{return await request('rclone/remotes/'+encodeURIComponent(currentRemote.name)+'/test',{method:'POST',body,signal});}catch(e){if(!signal.aborted&&!identityError(e.code)&&e.code==='rclone_changed')await refresh();throw e;}}}/>;
  if(['remote-new','remote-edit'].includes(panel.kind))return <RcloneRemoteForm remote={panel.kind==='remote-edit'?currentRemote:undefined} existingNames={remoteConfig.remotes.map(r=>r.name)} revision={panel.rcloneRevision??remoteConfig.revision} onDirty={()=>setDirty(true)} busy={busy} onCancel={close} onSave={(name,body)=>action('rclone/remotes'+(panel.kind==='remote-edit'?'/'+encodeURIComponent(name):''),panel.kind==='remote-edit'?'PUT':'POST',panel.kind==='remote-edit'?body:{...body,name},()=>{setSelectedRemote(name);setPanel(null);setNotice('Remote 已保存到应用专用配置。');})}/>;
  if(panel.kind==='remote-import')return <RcloneImportForm request={request} revision={remoteConfig.revision} existingNames={remoteConfig.remotes.map(r=>r.name)} onIdentityError={identityError} onCreateRemote={(name,body)=>action('rclone/remotes','POST',{...body,name},()=>{setSelectedRemote(name);setPanel(null);setNotice('Remote 已保存到应用专用配置。');})} shares={data.shares} onDiscover={async()=>{try{return await request('rclone/personal');}catch(e){identityError(e.code);throw e;}}} busy={busy} onCancel={close} onDirty={()=>setDirty(true)} onPreview={(body,done,onError)=>action('rclone/import/preview','POST',body,result=>{done(result);setDirty(true);},{mode:'keep',onError})} onSave={body=>action('rclone/import','POST',body,result=>{setSelectedRemote(body.names[0]);setPanel(null);setNotice('所选 Remote 已导入应用专用配置。');})}/>;
  if(panel.kind==='remote-delete')return <RcloneDelete remote={currentRemote} revision={panel.rcloneRevision??remoteConfig.revision} busy={busy} onCancel={close} onDelete={body=>action('rclone/remotes/'+encodeURIComponent(currentRemote.name),'DELETE',body,()=>{setPanel(null);setNotice('Remote 已从应用配置删除。');})}/>;
  if(['target-new','target-edit'].includes(panel.kind))return <TargetForm suspended={!!maintenance} target={panel.target} tasks={data.tasks} shares={data.shares} remotes={data.rclone?.remotes??[]} rcloneRevision={data.rclone?.revision} onBrowseRemote={browseRemote} onValidateRemote={validateRemote} onManage={()=>open('remote-new')} busy={busy} onDirty={()=>{setDirty(true);setPanelError('');}} onCancel={close} onSave={body=>action('targets'+(panel.target?'/'+panel.target.id:''),panel.target?'PUT':'POST',body,result=>{setSelectedTarget(result.id);setPanel(null);setNotice('备份目标已保存。');})}/>;
  if(['task-new','task-edit'].includes(panel.kind))return <TaskForm task={panel.task} data={data} busy={busy} onDirty={()=>{setDirty(true);setPanelError('');}} onCancel={close} onSave={body=>action('tasks'+(panel.task?'/'+panel.task.id:''),panel.task?'PUT':'POST',body,result=>{setSelected(result.id);setFilter('all');setTab('overview');setPoints(null);setGeneration('');setPanel(null);setNotice(panel.task?'任务修改已保存，运行时将重新检查授权。':'任务已保存，尚未执行。');})}/>;
  if(panel.kind==='execution-plan')return <ExecutionPlanPreview task={panel.task} instance={panel.instance} onIdentityError={identityError}/>;
  if(panel.kind==='backup'){
   const destination=data.targets.find(t=>t.id===panel.task.targetId);
   if(isOpenWrt(destination?.type))return <><TaskSummary task={panel.task} data={data}/><OpenWrtRestoreExecution busy={busy} onCancel={close} onPreview={signal=>request('tasks/'+panel.task.id+'/openwrt-preview',{method:'POST',body:{expectedRevision:panel.task.revision},signal})} onConfirm={confirmationToken=>operation(panel.task,'execute',{confirmationToken})}/></>;
   const force=panel.task.type==='backup'&&data.targets.some(t=>t.id===panel.task.targetId&&t.type==='duplicity');
   return <><TaskSummary task={panelTask} data={data}/>
    <form onSubmit={e=>{e.preventDefault();operation(panel.task,'execute',force?{forceFull:e.currentTarget.elements.full.checked}:{});}}><fieldset disabled={busy}>
     {force&&<label className="option-row"><input name="full" type="checkbox"/>本次强制全量</label>}
     {panelTask.type!=='export-config'&&<Limits restore={panelTask.type==='restore'} steps={processor&&recipe(processor,data.processors).steps}/>}
     <div className="panel-footer"><button type="button" onClick={close}>取消</button><button className="primary">开始{panelTask.type==='export-config'?'导出':taskKind(panelTask.type)}</button></div>
    </fieldset></form></>;
  }
  if(panel.kind==='restore')return <RestoreForm point={panel.point} task={panel.task} shares={data.shares} targets={data.targets} openWrtType={generations.find(g=>g.id===panel.generationId)?.sourcesSnapshot[0]?.source.type} onDirty={onDirty} onCancel={close} busy={busy} onSave={body=>action(()=>createRestore(request,data,panel,body),null,null,result=>{
   setSelected(result.id);setPoints(null);setGeneration('');setPanel(null);setPage('tasks');setFilter('all');setTab('overview');setNotice('恢复任务已创建，尚未执行。');
  })}/>;
  if(panel.kind==='points-reading')return <p>{busy?'正在读取所选代次的恢复点…':'读取未完成，请检查错误后关闭并重试。'}</p>;
  if(panel.kind==='source-testing')return <p role="status">正在测试已保存的 SSH 来源连接…</p>;
  if(panel.kind==='source-test-result'||panel.kind==='target-test-result'&&isOpenWrt(panel.target?.type))return <>{panel.code?<ErrorBox code={panel.code}/>:<><div className="result-icon">✓</div><h3>SSH连接读取成功</h3><p>已完成身份核验和对应类别的读取检查。测试不写入配置。</p></>}<button onClick={close}>关闭</button></>;
  if(panel.kind==='target-testing')return <p role="status">正在测试已保存的目标连接…</p>;
  if(panel.kind==='target-test-result')return <>{panel.code?<ErrorBox code={panel.code}/>:<><div className="result-icon">✓</div><h3>目标读取成功</h3><p>已验证可读取目标目录元数据；备份写入和恢复权限会在实际执行时检查。</p></>}<button onClick={close}>关闭</button></>;
  if(panel.kind==='run')return <><RunDetail run={runs.find(r=>r.id===panel.run.id)??panel.run} generations={generations}/>{['queued','running','stopping'].includes((runs.find(r=>r.id===panel.run.id)??panel.run).state)&&<button className="danger" onClick={()=>action('tasks/'+task.id+'/runs/'+panel.run.id+'/stop','POST',{},()=>setNotice('停止请求已受理，等待子进程退出。'),{mode:'keep'})}>停止执行</button>}</>;
  if(panel.kind==='schedule')return <ScheduleForm request={request} task={panelTask} disabled={busy} onDirty={()=>setDirty(true)} onCancel={close} onSave={(schedule,expectedRevision)=>action('tasks/'+panelTask.id+'/schedule','PUT',{schedule,expectedRevision},()=>{setPanel(null);setNotice('计划已保存。');})}/>;
  if(panel.kind==='execution')return <ExecutionForm allowReplace={!isOpenWrt(data.targets.find(t=>t.id===panelTask.targetId)?.type)} task={panelTask} disabled={busy} onDirty={()=>setDirty(true)} onCancel={close} onSave={(execution,expectedRevision)=>action('tasks/'+panelTask.id+'/settings','PUT',{execution,expectedRevision},()=>{setPanel(null);setNotice('执行设置已保存。');})}/>;
  if(panel.kind==='retention')return <RetentionForm file={panel.target?.type==='file'} task={panelTask} generationId={panel.generationId??panelTask.generationId} busy={busy} onCancel={close} onDirty={()=>setDirty(true)} onPreview={body=>request('tasks/'+panelTask.id+'/retention/preview',{method:'POST',body:{...body,expectedRevision:panelTask.revision}})} onSave={retention=>action('tasks/'+panelTask.id+'/settings','PUT',{retention,expectedRevision:panelTask.revision},()=>{setPanel(null);setNotice('保留策略已保存，仅影响后续成功备份。');})} onClean={token=>action('tasks/'+panelTask.id+'/retention/clean','POST',{token,expectedRevision:panelTask.revision},()=>{setPanel(null);setPoints(null);setNotice('保留清理已完成。');})}/>;
  if(panel.kind.startsWith('delete-')){
   const kind=panel.kind.slice(7),item=kind==='task'?panel.task:kind==='target'?panel.target:panel.run,refs=kind==='target'?data.tasks.filter(t=>t.targetId===item.id):[],blocked=refs.length>0;
   return <><div className="summary"><b>{item.name??'运行记录'}</b>{kind==='run'&&<Time value={item.startedAt}/>}</div>{blocked?<><div className="note warning">此目标有关联任务，禁止删除。请先删除任务或修改其目标。</div>{refs.map(t=><p key={t.id}>{t.name}</p>)}</>:<p>{kind==='task'?`将删除任务、旧代次及 ${runs.length} 条运行记录。来源、处理器和目标及其凭据将保留。`:kind==='target'?'将删除当前目标配置及其凭据。已有代次中的目标快照及其凭据将保留。':'将删除此条运行记录，并重新计算任务最近结果。'}用户源文件、已恢复文件和备份仓库中的数据均保留。</p>}<div className="panel-footer"><button disabled={busy} onClick={close}>取消</button>{!blocked&&<button className="danger" disabled={busy} onClick={()=>action(kind==='run'?'tasks/'+task.id+'/runs/'+item.id:(kind==='task'?'tasks/':'targets/')+item.id,'DELETE',{expectedRevision:kind==='run'?task.revision:item.revision},(_result,fresh)=>{setPanel(null);if(kind==='task'){setFilter('all');setSelected(fresh.tasks[0]?.id??'');setPoints(null);setGeneration('');setTab('overview');}setNotice('已删除应用记录；用户文件和备份均保留。');})}>确认删除</button>}</div></>;
  }
 }
 const panelTitle=panel?({'execution-plan':'执行计划',
  'sources-new':'新建来源','sources-edit':'编辑来源','processors-new':'新建处理器','processors-edit':'编辑处理器','definition-delete':panel.collection==='sources'?'删除来源':'删除处理器',
  'config-export':'导出配置','config-import':'导入配置','remote-test':'测试 rclone 连接','remote-new':'新建 Remote','remote-edit':'编辑 Remote','remote-import':'导入 rclone 配置','remote-delete':'删除 Remote','target-new':'新建目标','target-edit':'编辑目标','task-new':'新建任务','task-edit':'编辑任务',backup:panel.task?.type==='restore'?'立即恢复':panel.task?.type==='export-config'?'立即导出':'立即备份',restore:'恢复到新目录',result:'操作结果','delete-task':'删除任务','delete-target':'删除目标','delete-run':'删除运行记录','points-reading':'读取恢复点','source-testing':'测试SSH来源','source-test-result':'测试SSH来源','target-testing':'测试连接','target-test-result':'测试连接',run:'运行详情',schedule:'执行计划',execution:'执行设置',retention:'保留策略'}[panel.kind]):'';
 const subtitles={tasks:'管理备份、恢复与配置导出任务，查看最近运行与恢复点。',sources:'管理可复用的共享目录、文件、应用配置和恢复点。',processors:'管理备份方式和处理链，按顺序组合已保存的处理器。',targets:'统一管理本地、原生远端与 rclone 目标。',points:'查看恢复点，恢复到授权共享中的新目录。',status:'检查运行环境和共享授权，管理应用配置与调度。'};
 return <div className="db-app window"><header inert={narrow&&!!panel&&!maintenance||undefined}><b className="logo">D</b><strong>Duplicity Backup</strong><span className="sub">/ 文件备份与恢复</span><HeaderLinks/></header><div className={'grid '+(panel&&!maintenance?'open':'')}><nav aria-label="主导航" inert={narrow&&!!panel&&!maintenance||undefined}>{Object.entries(titles).map(([id,label])=><button key={id} className={page===id?'active':''} aria-current={page===id?'page':undefined} disabled={interactionDisabled} onClick={()=>navigate(id)}>{label}</button>)}{!restricted&&!loading&&<div className="target"><div className="eyebrow">所选任务的备份目标</div><b>{target?.name??'尚未配置'}</b>{target?.name!==targetLocation(target,data.shares)&&<p>{targetLocation(target,data.shares)}</p>}<span className="caption">{task?'任务：'+task.name:'在备份目标中保存配置'}</span></div>}</nav><main inert={narrow&&!!panel&&!maintenance||undefined}><h1 id="main-title" tabIndex="-1">{denied?'无法访问工作区':titles[page]}</h1><p className="subtitle">{subtitles[page]}</p>
 {maintenance?<section className="card detail" role="status"><h3>正在核对导入状态</h3><p>正在等待服务完成配置切换。连接中断后将自动重新检查。</p><div className="progress"/></section>:denied?<Empty title="需要当前飞牛管理员授权" text={message(denied)}><button onClick={()=>{setLoading(true);refresh();}}>重新检查</button></Empty>:loadError?<Empty title="任务加载失败" text={message(loadError)}><button onClick={()=>{setLoading(true);refresh();}}>重试</button></Empty>:loading?<div className="card detail" role="status" aria-busy="true"><p>正在读取任务与共享授权…</p>{[1,2,3].map(n=><div className="skeleton" key={n}/>)}</div>:<><ErrorBox code={error}/>{data.status?.readOnly&&<div className="note">当前为只读预览，请从飞牛桌面打开应用执行备份。</div>}{['sources','points'].includes(page)&&(!data.shares.some(s=>s.readable)||shareError)&&<div className="note warning" role="alert">{shareError?message(shareError):'暂无可用共享授权。请在飞牛应用设置中授权目录，再刷新。'}</div>}{page==='tasks'?tasksPage():['sources','processors'].includes(page)?
  <DefinitionWorkspace collection={page} data={data} selectedId={selection[page]} onSelect={id=>transition(()=>{setSelection({...selection,[page]:id});setPanel(null);setDirty(false);})}
   onTask={id=>choose(id,'tasks')} onTest={testSource} open={open} disabled={disabled}/>:page==='targets'?<><TargetWorkspace sources={data.sources} targets={data.targets} tasks={data.tasks} shares={data.shares} selectedId={selectedTarget} onSelect={id=>transition(()=>{setSelectedTarget(id);setPanel(null);setDirty(false);})} onTask={id=>choose(id,'tasks')} onCreate={()=>open('target-new')} onEdit={target=>open('target-edit',{target})} onTest={testTarget} onDelete={target=>open('delete-target',{target})} disabled={disabled}/><RcloneWorkspace config={data.rclone} selected={selectedRemote} onSelect={name=>transition(()=>{setSelectedRemote(name);setPanel(null);setDirty(false);})} onCreate={()=>open('remote-new')} onImport={()=>open('remote-import')} onTest={remote=>open('remote-test',{remote})} onEdit={remote=>open('remote-edit',{remote})} onDelete={remote=>open('remote-delete',{remote})} onRefresh={()=>transition(()=>refresh({announce:true}))} onOpenGraph={show=>transition(()=>{setPanel(null);setDirty(false);show();})} disabled={disabled}/></>:page==='points'?pointsPage():<>
  <section className="card"><div className="section-head"><h3>应用配置</h3><div className="actions">
   <button disabled={disabled} onClick={()=>open('config-export')}>导出配置</button>
   <button disabled={disabled} onClick={()=>open('config-import')}>导入配置</button>
  </div></div></section>
  <StatusWorkspace status={data.status} shares={data.shares} shareError={shareError} busy={interactionDisabled} onRefresh={()=>refresh({announce:true})}/><section className="card detail"><h3>调度设置</h3><ConcurrencyForm draft={concurrency} onChange={setConcurrency} instance={data.status?.configurationInstance} settings={settings} busy={disabled||!!panel} onSave={body=>action('settings','PUT',body,()=>{setConcurrency(null);setNotice('调度并发已保存。');})}/></section></>}</>}{notice&&<p className="notice" role="status">{notice}</p>}</main>{panel&&!restricted&&<Panel suspended={!!maintenance} key={panel.instance+':'+panel.kind+(panel.item?.id??panel.target?.id??panel.task?.id??panel.remote?.name??'')} title={panelTitle} subtitle={panel.item?.name??panel.target?.name??panel.task?.name??panel.remote?.name??subtitles[page]} narrow={narrow} busy={busy} onClose={close}>{busy&&<><div className="busy-line" role="status"><span className="spinner"/>正在执行，请稍候…</div><div className="progress"/><p className="caption">正在提交请求；已受理的执行在后台继续，可在运行记录查看最终结果。</p></>}{panel.reviewAfterImport&&<p className="note warning" role="status">配置已切换。旧草稿已保留，无法提交。请放弃草稿，核对当前配置后重新打开操作。</p>}<ErrorBox code={panelError}/><fieldset disabled={panel.reviewAfterImport} hidden={busy}>{panelBody()}</fieldset></Panel>}</div><footer inert={narrow&&!!panel&&!maintenance||undefined}><span>凭据保存在应用私有存储 · 不保存在浏览器</span><span className="footer-copyright">Copyright 2026 Timandes White</span><span className="footer-timezone">时间：{Intl.DateTimeFormat().resolvedOptions().timeZone}</span></footer>{discard&&<DiscardDialog onKeep={()=>{pending.current=null;setDiscard(false);}} onDiscard={()=>{const fn=pending.current;pending.current=null;setDiscard(false);setDirty(false);fn?.();}}/>}</div>;
}
