import React,{useRef,useState} from 'react';
import {rcloneFields,remoteNamePattern,manualRemoteTypes} from '../backup-rclone-schema.mjs';
import {groupRcloneFields,generateRemoteName,changeRemoteName,updateRemoteName} from './backup-rclone-form.mjs';
import {RequiredMark} from './backup-ui.jsx';

export function RcloneRemoteForm({remote,existingNames=[],revision,onSave,onCancel,onDirty,busy,initialFields,inactive=false,cancelLabel='取消',typeLocked=false}){
 const [nameState,setNameState]=useState(()=>({name:remote?.name??(initialFields?generateRemoteName(initialFields,existingNames):''),manual:!!remote})),[draft,setDraft]=useState(()=>({type:remote?.type??'smb',...(initialFields??{}),...(remote?.fields??{})})),[clear,setClear]=useState([]),[confirming,setConfirming]=useState(false);const pending=useRef(null);
 const name=nameState.name,schema=rcloneFields[draft.type],groups=groupRcloneFields(draft.type),refs=remote?.targets??[];
 function changeDraft(next){setDraft(next);if(!remote)setNameState(state=>updateRemoteName(state,next,existingNames));onDirty();}
 function change(key,value){changeDraft({...draft,[key]:value});}
 function submit(e){e.preventDefault();const fields={type:draft.type};for(const [key,spec] of Object.entries(schema)){if(spec.fixed)fields[key]=spec.fixed;else if(!spec.secret||draft[key])fields[key]=draft[key]??'';}
  const body={fields,clearFields:clear,expectedRevision:revision},finalName=remote?name:name||generateRemoteName(draft,existingNames);
  if(!remote)setNameState(state=>({...state,name:finalName}));
  if(refs.length){pending.current=body;setConfirming(true);}else onSave(finalName,body);
 }
 function renderField([key,spec]){const saved=remote?.type===draft.type&&remote.secretFields?.includes(key);
  return <label key={key}>{spec.label}{spec.required&&<RequiredMark/>}<input aria-label={spec.label} type={spec.secret?'password':'text'} required={!!spec.required&&(!saved||clear.includes(key))} maxLength={spec.max??4096} value={draft[key]??''} onChange={e=>change(key,e.target.value)} autoComplete={spec.secret?'new-password':'off'} spellCheck={false} placeholder={saved?'留空保留已保存值':undefined}/>{key==='known_hosts'&&<span className="hint">填写已独立核对的可信主机密钥，用于核对服务器身份。</span>}{spec.secret&&saved&&<span className="option-row"><input aria-label={'清除'+spec.label} type="checkbox" checked={clear.includes(key)} onChange={e=>{setClear(c=>e.target.checked?[...c,key]:c.filter(k=>k!==key));onDirty();}}/>清除已保存值</span>}</label>;
 }
 if(confirming)return <><div className="note warning">更新 Remote 将影响 {refs.length} 个关联目标及其任务。位置变化会建立新仓库代次，旧位置的恢复配置保留。</div><div className="summary"><b>{name}</b>{refs.map(t=><p key={t.id}>{t.name} · {t.taskCount} 个任务</p>)}</div><div className="panel-footer"><button onClick={()=>{pending.current=null;setConfirming(false);}}>返回编辑</button><button className="primary" disabled={busy} onClick={()=>onSave(name,pending.current)}>确认保存 Remote</button></div></>;
 return <form className="remote-form" aria-label={remote?'编辑 rclone Remote':'创建 rclone Remote'} autoComplete="off" onSubmit={submit}><fieldset disabled={busy||inactive}>
 <section aria-label="连接信息"><h3 className="remote-group-title">连接信息 <span>必填</span></h3><label>Remote 类型<RequiredMark/><select aria-label="Remote 类型" disabled={typeLocked||!!remote} required value={draft.type} onChange={e=>{changeDraft({type:e.target.value});setClear([]);}}>{(remote?[remote.type]:manualRemoteTypes).map(type=><option key={type} value={type}>{type==='smb'?'SMB · Windows / NAS 共享':type.toUpperCase()}</option>)}</select></label>{groups.required.map(renderField)}</section>
 <section className="remote-optional" aria-label="选填"><h3 className="remote-group-title">选填 <span>按需填写</span></h3><label><span className="remote-name-label">Remote 名称{!remote&&<span className={'remote-name-status'+(nameState.manual?' manual':'')}>{nameState.manual?'已手工命名':'自动生成'}</span>}</span><input aria-label="Remote 名称" value={name} onChange={e=>{setNameState(changeRemoteName(e.target.value));onDirty();}} maxLength="64" pattern={remoteNamePattern} readOnly={!!remote} spellCheck={false} placeholder="根据连接信息自动生成"/>{!remote&&<span className="hint">{nameState.manual?'已保留你的名称。清空后，再改其他内容可恢复自动生成。':'无需起名，也可以填写自己容易识别的名称。'}</span>}</label>{groups.optional.map(renderField)}</section>
 <details className="remote-advanced" key={draft.type}><summary><span>高级选项</span><small>{groups.advanced.length>3?'更多连接与存储设置':groups.advanced.map(([,spec])=>spec.label).join('、')}</small></summary><div>{groups.advanced.map(renderField)}</div></details>
 <p className="caption">保存到应用专用配置，密码不会回显。</p><div className="panel-footer"><button type="button" onClick={onCancel}>{cancelLabel}</button><button className="primary">保存 Remote</button></div></fieldset></form>;
}
