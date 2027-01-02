import {openWrtNames} from '../backup-openwrt-model.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {message,stateName} from './backup-api.mjs';
export function useNarrow(){const [narrow,set]=useState(false);useEffect(()=>{const media=matchMedia('(max-width:1050px)');const update=()=>set(media.matches);update();media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);return narrow;}
export function FocusRegion({children,onEscape,modal=false,className,...props}){
  const ref=useRef(null),escape=useRef(onEscape);escape.current=onEscape;
  useEffect(()=>{const previous=document.activeElement;ref.current?.querySelector('[data-panel-title]')?.focus();return()=>{if(previous?.isConnected)previous.focus();else document.querySelector('#main-title')?.focus();};},[]);
  function keydown(e){if(e.key==='Escape'){e.stopPropagation();escape.current?.();}if(e.key!=='Tab'||!modal)return;const items=[...ref.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,a[href]')].filter(el=>el.getClientRects().length);const first=items[0],last=items.at(-1);if(!items.length){e.preventDefault();return;}if(e.shiftKey&&(document.activeElement===first||document.activeElement.matches('[data-panel-title]'))){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}
  return <section ref={ref} onKeyDown={keydown} className={className} {...props}>{children}</section>;
}
export function Panel({title,subtitle,onClose,busy=false,children,narrow,suspended=false}){return <>{!suspended&&<div className="drawer-shade" aria-hidden="true" onClick={()=>!busy&&onClose()}/>}<FocusRegion hidden={suspended} inert={suspended||undefined} className="panel"  role={narrow?'dialog':'complementary'} aria-modal={narrow||undefined} aria-label="操作面板" aria-labelledby="panel-title" modal={narrow} onEscape={()=>!busy&&onClose()}><div className="panel-head"><div><div className="eyebrow">任务操作</div><h2 id="panel-title" tabIndex="-1" data-panel-title>{title}</h2></div><button type="button" aria-label="关闭操作面板" className="quiet close" disabled={busy} onClick={onClose}>×</button></div><div className="panel-body"><p className="panel-desc">{subtitle}</p>{children}</div></FocusRegion></>;}
export function DiscardDialog({onKeep,onDiscard}){return <div className="veil"><FocusRegion className="modal" role="dialog" aria-modal="true" aria-labelledby="discard-title" modal onEscape={onKeep}><h2 id="discard-title" tabIndex="-1" data-panel-title>放弃未保存的修改？</h2><p>本次填写的内容尚未保存或提交，离开后将丢弃。</p><div className="actions"><button onClick={onKeep}>继续编辑</button><button className="primary" onClick={onDiscard}>放弃修改</button></div></FocusRegion></div>;}

export function HeaderLinks(){return <div className="header-links" role="group" aria-label="项目支持">
  <a href="https://github.com/Timandes" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor"><path d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.73 1.16 1.73 1.16 1.01 1.73 2.65 1.23 3.3.94.1-.73.4-1.23.72-1.51-2.5-.29-5.13-1.25-5.13-5.56 0-1.23.44-2.23 1.16-3.02-.12-.29-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.15a10.8 10.8 0 0 1 5.63 0c2.15-1.45 3.09-1.15 3.09-1.15.61 1.55.23 2.69.11 2.98.72.79 1.16 1.79 1.16 3.02 0 4.32-2.63 5.27-5.14 5.55.4.35.76 1.03.76 2.08v3.11c0 .3.2.65.77.54A11.25 11.25 0 0 0 12 .75Z"/></svg>联系作者</a>
  <a href="https://github.com/Timandes/duplicity-backup/issues" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 .3c0 1.7-2.5 2-2.5 3.7"/><circle cx="12" cy="16.5" r=".9" fill="currentColor" stroke="none"/></svg>提问题</a>
</div>;}

export const targetKind=kind=>({...openWrtNames,local:'本地目录',native:'原生远端',rclone:'rclone 远端',file:'独立文件',directory:'新目录',download:'浏览器下载',duplicity:'Duplicity 仓库','application-config':'应用配置'}[kind]??kind);
export const taskKind=kind=>({backup:'备份',restore:'恢复','export-config':'导出配置',points:'读取恢复点',clean:'清理旧链'}[kind]??kind);
export function targetLocation(target,shares=[]){
 const ext=target?.ext,loc=ext?.location??ext;
 if(ext?.connection)return 'root@'+ext.connection.host+':'+ext.connection.port;
 if(loc?.shareId)return [shares.find(s=>s.id===loc.shareId)?.label??loc.shareId,loc.path].filter(Boolean).join(' / ');
 return loc?.kind==='rclone'?loc.remote+':/'+loc.path:loc?.url??ext?.fileName??'—';
}
export function targetLabel(target,shares){
 const address=targetLocation(target,shares);
 return target?.name&&target.name!==address?target.name+' · '+address:address;
}
export function sourceLabel(task,sources=[]){
 return task.ext.sources.map(({sourceId,mountPath})=>{
  const source=sources.find(s=>s.id===sourceId);
  return (source?.name??'来源不可用')+(mountPath?' → '+mountPath:'');
 }).join('、');
}
export function readiness(task,data){
 const target=data.targets.find(t=>t.id===task?.targetId);
 if(!task||!target)return 'invalid_task';
 const loc=target.ext.location??target.ext;
 if((target.type==='duplicity'||task.type==='restore')&&data.status?.duplicity?.state!=='ready')return 'cli_unavailable';
 if(loc.kind==='rclone'&&!target.credentialConfigured)return 'rclone_not_ready';
 if((loc.kind==='rclone'||target.type==='file'&&loc.kind==='native')&&data.status?.rclone?.state!=='ready')return 'rclone_unavailable';
 if(loc.shareId&&!data.shares.some(s=>s.id===loc.shareId&&s.writable))return 'authorization_required';
 for(const binding of task.ext.sources){
  const source=data.sources.find(s=>s.id===binding.sourceId);
  if(!source)return 'source_not_found';
  const {shareId}=source.ext.input??source.ext;
  if(shareId&&!data.shares.some(s=>s.id===shareId&&s.readable))return 'authorization_required';
 }
 return '';
}
export function RequiredMark(){return <span className="required-mark" aria-hidden="true">*</span>;}
export function Time({value}){const date=new Date(value);return value&&Number.isFinite(date.getTime())?<time dateTime={date.toISOString()}>{date.toLocaleString('zh-CN',{hour12:false})}</time>:<>—</>;}
export const Badge=({state})=><span className={'pill '+({succeeded:'ok',failed:'bad',interrupted:'bad',running:'busy'}[state]??'')}>{stateName(state)}</span>;
export function ErrorBox({code}){return code?<div className="note error" role="alert"><p>{message(code)}</p><details><summary>查看错误详情</summary><p>诊断代码：<code>{code}</code></p><p>只展示脱敏分类，不包含原始命令和日志。</p></details></div>:null;}
export function Empty({title,text,children}){return <section className="card empty"><div className="symbol">▤</div><h3>{title}</h3><p>{text}</p>{children}</section>;}
export function Limits({restore=false,steps=[]}){
 const archive=steps.some(p=>p.type==='archive'&&p.ext.direction==='pack');
 return <details className="limits"><summary>{restore?'恢复':'备份'}说明</summary><p>{archive?'普通归档采用流式处理，不设固定总大小或文件数量上限，来源目录遍历最多 128 层。':'不设固定备份大小或文件数量上限。'}直接读取来源，处理步骤之间不保存完整文件。引擎工作文件和最终输出会检查可用空间，空间不足会中止。拒绝链接、硬链接和特殊文件；读取期间源文件仍可能变化。</p>{restore&&<p>支持跨文件系统恢复，只发布到尚不存在的新目录，不覆盖已有内容；提交前重新检查共享授权、远端完整备份链和精确恢复点。不承诺所有权、ACL 或完整元数据保真。</p>}</details>;}
export function TaskSummary({task,data}){
 const target=data.targets.find(t=>t.id===task.targetId),processor=data.processors.find(p=>p.id===task.processorId);
 return <div className="summary"><b>{task.name||taskKind(task.type)}</b><dl className="kv">
  <dt>类型</dt><dd>{taskKind(task.type)}</dd><dt>来源</dt><dd>{sourceLabel(task,data.sources)}</dd>
  <dt>处理器</dt><dd>{processor?.name??'不可用'}</dd><dt>目标</dt><dd>{targetLabel(target,data.shares)}</dd>
  {openWrtNames[target?.type]&&<><dt>配置类别</dt><dd>{openWrtNames[target.type]}</dd></>}
  <dt>计划</dt><dd>{task.schedule?.enabled?'定时已启用 · '+task.schedule.timeZone:'手动执行'}</dd>
 </dl></div>;
}
export function RunDetail({run,generations=[]}){const generation=generations.find(g=>g.id===run.generationId);return <div className="summary"><b>{taskKind(run.kind)} · {run.trigger==='schedule'?'定时':'手动'} <Badge state={run.state}/></b><dl className="kv"><dt>执行时目标</dt><dd>{generation?.targetSnapshot.name??run.targetName??'历史目标未知'}{generation&&generation.targetSnapshot.name!==targetLocation(generation.targetSnapshot)&&<p>{targetLocation(generation.targetSnapshot)}</p>}</dd><dt>仓库代次</dt><dd>{run.generationId}</dd><dt>开始时间</dt><dd><Time value={run.startedAt}/></dd><dt>结束时间</dt><dd><Time value={run.finishedAt}/></dd></dl>{run.result?.kind==='openwrt-configuration'&&<p>已恢复 {run.result.recordCount} 条记录 · {run.result.running?'已重载服务':'服务保持停止'}</p>}{run.backupSucceededAt&&<p>{run.kind==='restore'?'恢复完成':'备份成功'}：<Time value={run.backupSucceededAt}/></p>}{run.retention&&<p className={run.retention.state==='warning'?'note warning':'caption'}>保留清理：{run.retention.state==='warning'?'结果待核对，备份已成功':`已删除 ${run.retention.deleted} 个恢复点`}</p>}{run.cleanup&&<p className="note warning">未能确认远端残留文件已清理，请核对目标空间。</p>}<ErrorBox code={run.detail}/></div>;}
