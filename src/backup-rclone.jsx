import React,{useEffect,useRef,useState} from 'react';
import {RcloneDependencyGraph} from './backup-rclone-graph.jsx';
import {message} from './backup-api.mjs';
export {RcloneImportForm} from './backup-rclone-import.jsx';
export {RcloneRemoteForm} from './backup-rclone-remote-form.jsx';
import {Time} from './backup-ui.jsx';
import {rcloneConnectionMessage} from './backup-api.mjs';

export function RcloneWorkspace({config,selected,onSelect,onCreate,onImport,onEdit,onDelete,onTest,onRefresh,onOpenGraph,disabled}){
 const [graphOpen,setGraphOpen]=useState(false);
 const remotes=config?.remotes??[],remote=remotes.find(r=>r.name===selected)??remotes[0];
 return <section aria-label="rclone 配置管理"><div className="section-head"><h2>rclone 配置</h2></div><p className="caption">管理应用专用配置。导入会复制所选 Remote，与用户原配置互不影响。</p><div className="toolbar"><button aria-label="新建 Remote" className="primary" disabled={disabled} onClick={onCreate}>＋ 新建 Remote</button><button disabled={disabled} onClick={onImport}>导入 rclone 配置</button><button disabled={disabled} onClick={()=>onOpenGraph?onOpenGraph(()=>setGraphOpen(true)):setGraphOpen(true)}>Remote 依赖图</button><span className="count">{remotes.length} 个 Remote</span><button className="quiet small" disabled={disabled} onClick={onRefresh}>刷新 Remote</button></div>
 {!remote?<section className="card empty"><h3>添加第一个 rclone Remote</h3><p>新建连接配置，或导入现有 rclone.conf，再在备份目标中选择。</p></section>:<><section className="card"><table className="table" aria-label="rclone Remote 列表"><thead><tr><th>Remote / 类型</th><th>配置状态</th><th>关联目标</th></tr></thead><tbody>{remotes.map(r=><tr key={r.name} className={'selectable-row '+(r.name===remote.name?'selected':'')} aria-selected={r.name===remote.name} aria-disabled={!!disabled} onClick={()=>{if(!disabled)onSelect(r.name);}}><td><button className="task-link" disabled={disabled} onClick={e=>{e.stopPropagation();onSelect(r.name);}}>{r.name}</button><small>{r.type}</small></td><td><span className={'pill '+(r.ready?'ok':'bad')}>{r.ready?'配置检查通过':r.importable?'待补充配置':'配置不受支持'}</span></td><td>{r.targets.length} 个</td></tr>)}</tbody></table></section><section className="card detail"><div className="section-head"><h3>Remote：{remote.name}</h3><div className="actions"><button className="small" disabled={disabled||!remote.ready} title={remote.ready?undefined:'请先补充配置并通过本地检查'} onClick={()=>onTest(remote)}>测试连接</button><button className="small" disabled={disabled||!remote.importable} onClick={()=>onEdit(remote)}>编辑 Remote</button><button className="small danger" disabled={disabled} onClick={()=>onDelete(remote)}>删除 Remote</button></div></div><dl className="kv"><dt>后端</dt><dd>{remote.type}</dd><dt>凭据</dt><dd>{remote.secretFields.length?'已配置，不回显':'未保存秘密字段'}</dd><dt>状态</dt><dd>{remote.ready?'已通过本地配置检查；远端访问由测试连接验证。':message(remote.reason||'rclone_not_ready')}</dd></dl><h3>直接依赖</h3><p className="caption">{(remote.dependencies??[]).map(ref=>ref.name).join('、')||'无'}</p><h3>被哪些 Remote 引用</h3><p className="caption">{(remote.dependents??[]).join('、')||'无'}</p>{remote.targets.length>0&&<><h3>关联目标 {remote.targets.length}</h3>{remote.targets.map(t=><div className="activity" key={t.id}><b>{t.name}</b><span>{t.direct?'直接使用':'经 '+t.via+' 引用'} · {t.taskCount} 个任务</span></div>)}</>}</section></>}
 <details className="limits"><summary>配置文件与导入说明</summary><p><code>{config?.configPath}</code></p><p>应用账户专用，目录 0700、文件 0600；使用 fnOS 系统 rclone。支持 S3、SFTP、WebDAV、SMB，以及 crypt、alias、union、combine 组合 Remote。导入不读取原配置引用的本地密钥文件；加密配置请先自行导出明文。不支持直接引用用户配置。</p></details>{graphOpen&&<RcloneDependencyGraph remotes={remotes} revision={config?.revision} selectedName={selected} onSelect={onSelect} onClose={()=>setGraphOpen(false)} onEdit={remote=>{setGraphOpen(false);onEdit(remote);}} onRefresh={onRefresh}/>}</section>;
}

export function RcloneDelete({remote,revision,onDelete,onCancel,busy}){return <><div className="summary"><b>{remote.name}</b></div>{remote.dependents?.length?<><div className="note warning">此 Remote 仍被其他 Remote 引用。请先修改引用关系。</div>{remote.dependents.map(name=><p key={name}>{name}</p>)}</>:remote.targets.length?<><div className="note warning">此 Remote 仍被备份目标引用。请先修改或删除关联目标。</div>{remote.targets.map(t=><p key={t.id}>{t.name}</p>)}</>:<p>将从应用配置文件删除此 Remote 及其凭据。远端备份文件保留。</p>}<div className="panel-footer"><button onClick={onCancel}>取消</button>{!remote.targets.length&&!remote.dependents?.length&&<button className="danger" disabled={busy} onClick={()=>onDelete({expectedRevision:revision})}>确认删除 Remote</button>}</div></>;}

export function RcloneConnectionTest({remote,revision,onTest,onCancel,busy=false}){
 const [path,setPath]=useState(''),[testing,setTesting]=useState(false),[result,setResult]=useState(null),[error,setError]=useState('');const active=useRef(null);
 useEffect(()=>{setResult(null);setError('');return()=>{active.current?.abort();active.current=null;};},[remote.name,revision]);
 async function submit(event){
  event.preventDefault();if(active.current||busy)return;
  const controller=new AbortController();active.current=controller;setTesting(true);setResult(null);setError('');
  try{const value=await onTest({expectedRevision:revision,path},controller.signal);if(active.current===controller&&!controller.signal.aborted)setResult(value);}
  catch(e){if(active.current===controller)setError(controller.signal.aborted?'operation_interrupted':e.code??'transport_failed');}
  finally{if(active.current===controller){active.current=null;setTesting(false);}}
 }
 const example={s3:'bucket/prefix',smb:'share/folder',sftp:'backup/folder',webdav:'backup/folder',alias:'backup/folder',crypt:'backup/folder',union:'backup/folder',combine:'mount/backup'}[remote.type];
 return <form aria-label="rclone 连接测试" onSubmit={submit}><div className="summary"><b>Remote：{remote.name}</b><p>使用已保存配置；留空测试该 Remote 的默认根目录。</p></div><fieldset disabled={busy||testing}><label>测试路径<input aria-label="测试路径" value={path} maxLength="1024" placeholder="留空测试根目录" autoComplete="off" spellCheck={false} onChange={e=>{setPath(e.target.value);setResult(null);setError('');}}/><span className="hint">相对路径示例：{example}。单独填写 / 也表示默认根目录。</span></label></fieldset>
 <p className="caption">测试位置：<code>{remote.name+':'+(path==='/'?'':path)}</code></p><p className="caption">仅列举一层目录，最多 30 秒；不读取文件正文或写入远端数据。</p>
 {testing&&<p role="status" className="busy-line"><span className="spinner"/>正在测试连接…</p>}
 {error&&<div role="alert" className="note error">{rcloneConnectionMessage(error)}</div>}
 {result&&<div role="status" className="summary"><div className="result-icon">✓</div><h3>连接测试通过（可读取目录）</h3><dl className="kv"><dt>测试位置</dt><dd><code>{result.remote+':'+result.path}</code></dd><dt>测试时间</dt><dd><Time value={result.testedAt}/></dd></dl><p>已验证本次目录读取；写入权限需在实际备份时检查。</p>{remote.type==='s3'&&<p>S3 空前缀可能返回空列表；读取成功不保证该前缀已有对象。</p>}</div>}
 <div className="panel-footer"><button type="button" onClick={onCancel}>{testing?'取消测试并关闭':'关闭'}</button><button type="submit" className="primary" disabled={busy||testing}>开始测试</button></div></form>;
}
