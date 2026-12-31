import React,{useEffect,useRef,useState} from 'react';
import {request,message} from './backup-api.mjs';
import {ErrorBox,RequiredMark,Time} from './backup-ui.jsx';
import {scanInputView} from './backup-lan-view.mjs';

const activeJob=job=>job&&['discovering','scanning','stopping'].includes(job.status);
const warningText={discovery_no_interface:'未找到可用的自动发现接口，已继续网段扫描。',discovery_multicast_unavailable:'服务公告不可达，已继续网段扫描。',discovery_probe_failed:'部分地址探测失败，请核对网络后重试。',discovery_failed:'扫描未完成，已保留已有结果。'};
const sources=row=>row.sources.map(s=>({mdns:'自动发现',wsd:'自动发现',scan:'网段扫描'}[s])).filter((s,i,a)=>a.indexOf(s)===i).join(' · ');
export function RcloneLanDiscovery({active,busy,onDirty,onSelect,onIdentityError}){
 const [defaults,setDefaults]=useState(null),[scan,setScan]=useState({job:null,previous:null}),[cidr,setCidr]=useState(''),[port,setPort]=useState('445');
 const [loading,setLoading]=useState(false),[mutating,setMutating]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState('');
 const [operationError,setOperationError]=useState('');
 const inputDirty=useRef(false),loaded=useRef(false),epoch=useRef(0),alive=useRef(true),lock=useRef(false),buttons=useRef([]),callbacks=useRef({});callbacks.current={onDirty,onSelect,onIdentityError};
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;epoch.current++;};},[]);
 useEffect(()=>{
  if(!active)return;let cancelled=false,timer;setLoading(!loaded.current);
  async function poll(){
   const version=epoch.current;
   try{
    if(!loaded.current){const d=await request('rclone/discovery/defaults');if(cancelled)return;loaded.current=true;setDefaults(d);if(!inputDirty.current)setCidr(d.cidr);}
    if(lock.current)return;
    const result=await request('rclone/discovery');
    if(!cancelled&&version===epoch.current){setScan(result);setError('');if(!inputDirty.current&&result.job){setCidr(result.job.cidr);setPort(String(result.job.port));}}
   }catch(e){if(!cancelled){callbacks.current.onIdentityError?.(e.code);setError(e.code??'transport_failed');}}
   finally{if(!cancelled){setLoading(false);timer=setTimeout(poll,1000);}}
  }
  poll();return()=>{cancelled=true;clearTimeout(timer);};
 },[active]);
 const job=scan.job,running=activeJob(job),disabled=busy||mutating||loading;
 const visibleInput=scanInputView(job,{cidr,port});
 const rows=new Map();for(const r of scan.previous?.results??[])rows.set(r.host+':'+r.port,{...r,old:true});for(const r of job?.results??[])rows.set(r.host+':'+r.port,{...r,old:false});
 const servers=[...rows.values()],chosen=rows.get(selected),complete=job?.status==='completed',percent=job?Math.floor(job.processed/job.total*100):0;
 async function mutate(){
  if(lock.current)return;lock.current=true;epoch.current++;setMutating(true);setOperationError('');
  try{const result=await request('rclone/discovery'+(running?'/stop':''),{method:'POST',body:running?{id:job.id}:{cidr:cidr.trim(),port}});if(alive.current){inputDirty.current=true;setScan(result);setCidr(result.job.cidr);setPort(String(result.job.port));}}
  catch(e){if(alive.current){callbacks.current.onIdentityError?.(e.code);setOperationError(e.code??'transport_failed');}}
  finally{lock.current=false;if(alive.current)setMutating(false);}
 }
 function chooseKey(index){const row=servers[index];if(row){setSelected(row.host+':'+row.port);buttons.current[index]?.focus();}}
 return <div className="lan-discovery">
  <h3>发现局域网中的 SMB 服务器</h3><p className="caption">先自动发现，再完整扫描选定网段。选择设备后补充账号信息。</p>
  <div className="lan-network-fields"><label>扫描网段<RequiredMark/><input aria-label="扫描网段" value={visibleInput.cidr} disabled={disabled||running} placeholder="例如 192.168.1.0/24" spellCheck={false} onChange={e=>{inputDirty.current=true;setCidr(e.target.value);setOperationError('');onDirty();}}/></label><label>端口<input aria-label="扫描端口" value={visibleInput.port} disabled={disabled||running} inputMode="numeric" maxLength="5" onChange={e=>{inputDirty.current=true;setPort(e.target.value);setOperationError('');onDirty();}}/></label></div>
  <p className="caption lan-network-hint">{loading?'正在读取网络信息…':defaults?.source==='gateway'?<>默认网关 {defaults.gateway} · 接口 {defaults.interface}</>:defaults?.source==='configured'?'已使用部署配置提供的默认网段，可修改。':'未识别局域网网段，请填写。'}{defaults?.mode==='bridge'&&' Docker bridge 中自动发现可能不可达，仍可扫描所填网段。'}</p>
  <ErrorBox code={operationError||error}/><div className="lan-scan-controls"><button type="button" className={running?'':'primary'} disabled={disabled||job?.status==='stopping'||!running&&(!cidr.trim()||!port)} onClick={mutate}>{mutating?'正在提交…':job?.status==='stopping'?'正在停止…':running?'停止扫描':job?'重新扫描':'开始扫描'}</button><span className="caption">{running?'可随时停止，已有结果保留':job?'扫描结果已保留':'仅在点击后开始'}</span></div>
  {job&&<section className={'lan-scan-status '+(complete?'complete':'')} role="status" aria-label="扫描状态"><div className="lan-status-head"><strong>{({discovering:'正在自动发现…',scanning:'正在扫描整个网段…',stopping:'正在停止扫描…',completed:'扫描完成',cancelled:'扫描已停止',failed:'扫描未完成'})[job.status]}</strong><span>{job.status==='discovering'?'第 1 / 2 阶段':percent+'%'}</span></div><p>{job.status==='discovering'?'查找 SMB 服务公告，随后扫描整个网段。':`已处理 ${job.processed.toLocaleString()} / ${job.total.toLocaleString()} 个地址，发现 ${job.results.length} 台服务器`}</p><div className="lan-progress" role="progressbar" aria-label="网段扫描进度" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.processed}><span style={{width:(job.status==='discovering'?12:18+percent*.82)+'%'}}/></div><div className="lan-stages"><span>自动发现</span><span>扫描整个网段</span><span>保留结果</span></div></section>}
  {job?.warnings.map(code=><p className="caption" key={code}>{warningText[code]??message(code)}</p>)}
  {!servers.length?<div className="lan-empty"><span aria-hidden="true">⌕</span><h4>{running?'正在寻找服务器…':job?'暂未发现 SMB 服务器':'设备就在你的网络里'}</h4><p>{running?'结果将陆续显示，无需等待扫描结束。':job?'可以检查网段和端口后重新扫描，或手工新建 Remote。':'点击「开始扫描」，寻找可用的 SMB 服务器。'}</p></div>:<section className="lan-results" aria-label="已发现的服务器"><div className="lan-results-head"><h4>发现的服务器 <span>{servers.length}</span></h4><span className="caption">确认响应 SMB</span></div><div role="radiogroup" aria-label="选择 SMB 服务器">{servers.map((r,index)=>{const key=r.host+':'+r.port;return <button key={key} type="button" role="radio" aria-checked={selected===key} aria-label={'选择 '+(r.name||r.host)+' '+r.host+' 端口 '+r.port} ref={b=>buttons.current[index]=b} className={'lan-server '+(selected===key?'selected':'')} disabled={busy} onClick={()=>setSelected(key)} onKeyDown={e=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();chooseKey(e.key==='Home'?0:e.key==='End'?servers.length-1:(index+(['ArrowUp','ArrowLeft'].includes(e.key)?-1:1)+servers.length)%servers.length);}}}><span className="lan-radio"/><span className="lan-server-copy"><b>{r.name||'未获取设备名称'}</b><code>{r.host} : {r.port}</code><small>验证时间：<Time value={r.verifiedAt}/></small></span><span className={'lan-source '+(r.old?'old':'')}>{r.old?'上次发现':sources(r)}</span></button>;})}</div><p className="caption">{scan.previous?'上次结果继续保留；本轮重新发现后更新标记。':'结果按地址和端口去重。'} 发现成功不代表账号或共享权限已验证。</p></section>}
  <div className="lan-note">发现设备不需要账号密码。共享与目录在创建备份目标时选择。</div>
  <div className="panel-footer"><span className="caption">{chosen?'已选择 '+chosen.host+' : '+chosen.port:'请选择一台服务器'}</span><button type="button" className="primary" disabled={busy||!chosen} onClick={()=>{onDirty();onSelect(chosen);}}>补充连接信息</button></div>
 </div>;
}
