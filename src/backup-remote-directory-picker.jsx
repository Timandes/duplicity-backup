import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {remoteDirectoryPath} from '../backup-entity-validation.mjs';
import {message} from './backup-api.mjs';

const Folder=()=> <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" fill="#e7effe" stroke="currentColor" strokeWidth="1.5"/><path d="M3 10h18" stroke="currentColor" strokeWidth="1.5"/></svg>;
const browseMessage=code=>({rclone_changed:'Remote 配置已变化，请刷新后重新确认。',cli_permission_denied:'没有访问此目录的权限，请选择其他目录或检查 Remote 配置。',cli_timeout:'读取目录超时，请重试或填写更具体的路径。',cli_failed:'无法读取远端目录，请检查网络和 Remote 配置。'}[code]??message(code));

export function RemoteDirectoryPicker({remote,initialPath,revision,onBrowse,onValidate,onSelect,onClose}){
 const dialog=useRef(null),controller=useRef(null),sequence=useRef(0),browse=useRef(onBrowse),currentRevision=useRef(revision),lastRevision=useRef(revision);
 browse.current=onBrowse;currentRevision.current=revision;
 const validate=useRef(onValidate);validate.current=onValidate;
 const [initial]=useState(()=>{try{return {path:remoteDirectoryPath(initialPath),notice:''};}catch{return {path:'',notice:'输入路径格式无效，已打开根目录。'};}});
 const [view,setView]=useState({path:initial.path,busy:true,directories:[],error:''});
 async function load(path){
  controller.current?.abort();const request=new AbortController();controller.current=request;const token=++sequence.current,expectedRevision=currentRevision.current;
  setView({path,busy:true,directories:[],error:''});
  try{
   const result=await browse.current({path,expectedRevision},request.signal);
   if(token!==sequence.current||request.signal.aborted)return;
   if(result.revision!==currentRevision.current){setView({path,busy:false,directories:[],error:'rclone_changed'});return;}
   setView({path,busy:false,directories:result.directories,revision:result.revision,error:''});
  }catch(error){if(token===sequence.current&&!request.signal.aborted)setView({path,busy:false,directories:[],error:error.code??'transport_failed'});}
 }
 async function confirm(){
  if(view.busy||view.error||view.confirming)return;
  controller.current?.abort();const request=new AbortController();controller.current=request;const token=++sequence.current,expectedRevision=view.revision;
  setView(previous=>({...previous,confirming:true}));
  try{
   const result=await validate.current(expectedRevision,request.signal);
   if(token!==sequence.current||request.signal.aborted)return;
   if(result.revision!==expectedRevision||currentRevision.current!==expectedRevision)throw Object.assign(Error(),{code:'rclone_changed'});
   onSelect(view.path);
  }catch(error){if(token===sequence.current&&!request.signal.aborted)setView(previous=>({...previous,confirming:false,error:error.code??'transport_failed',directories:[]}));}
 }
 useEffect(()=>{
  const node=dialog.current,previous=document.activeElement;node.showModal();load(initial.path);
  return()=>{sequence.current++;controller.current?.abort();node.close();if(previous?.isConnected)previous.focus();};
 },[]);
 useEffect(()=>{
  if(lastRevision.current===revision)return;lastRevision.current=revision;sequence.current++;controller.current?.abort();
  setView(previous=>({...previous,busy:false,confirming:false,directories:[],error:'rclone_changed'}));
 },[revision]);
 const parts=view.path?view.path.split('/'):[],selectable=!view.busy&&!view.error&&!view.confirming;
 return createPortal(<dialog ref={dialog} className="remote-dir-picker" aria-labelledby="remote-dir-title" aria-describedby="remote-dir-description" onKeyDown={event=>event.stopPropagation()} onCancel={event=>{event.preventDefault();onClose();}}>
  <div className="dir-dialog-header"><div><h2 id="remote-dir-title">选择远端目录</h2><p id="remote-dir-description">Remote：{remote.name} · {remote.type.toUpperCase()}</p></div><button type="button" className="quiet close" aria-label="关闭目录选择" onClick={onClose}>×</button></div>
  <div className="dir-dialog-body">
   <nav className="dir-breadcrumb" aria-label="当前目录"><button type="button" onClick={()=>load('')}>根目录</button>{parts.map((name,index)=><React.Fragment key={index}><span aria-hidden="true">/</span><button type="button" onClick={()=>load(parts.slice(0,index+1).join('/'))}>{name}</button></React.Fragment>)}</nav>
   {initial.notice&&<p className="dir-initial-notice" role="status">{initial.notice}</p>}
   <div className="dir-toolbar"><button type="button" disabled={!view.path} onClick={()=>load(parts.slice(0,-1).join('/'))}><span aria-hidden="true">↑ </span>返回上级</button><button type="button" onClick={()=>load(view.path)}><span aria-hidden="true">↻ </span>刷新</button><span>{selectable?view.directories.length+' 个目录':''}</span></div>
   <div className="dir-list" aria-label="远端目录列表" aria-busy={view.busy} aria-live="polite">
    {view.busy?<div className="dir-status" role="status"><span className="spinner"/>正在读取目录…</div>:view.error?<div className="dir-status dir-error" role="alert"><b>目录读取失败</b><p>{browseMessage(view.error)}</p></div>:!view.directories.length?<div className="dir-status"><Folder/><b>此目录下没有子目录</b><p>可以直接选择当前目录作为备份存储位置。</p></div>:<><div className="dir-list-heading">目录名称</div>{view.directories.map(item=><button type="button" className="dir-folder" key={item.name} disabled={!item.selectable} aria-label={item.selectable?'进入 '+item.name:item.name} onClick={()=>load(item.path)}><Folder/><span className="dir-name">{item.name}{!item.selectable&&<small>名称包含当前目标不支持的字符或路径过长</small>}</span>{item.selectable&&<span className="dir-arrow" aria-hidden="true">›</span>}</button>)}</>}
   </div>
   <p className="dir-note">仅浏览已有目录。需要使用新路径时，请返回表单直接填写。</p>
  </div>
  <div className="dir-dialog-footer"><div className="dir-selection">将选择<code>{remote.name+':/'+view.path}</code></div><button type="button" onClick={onClose}>取消</button><button type="button" className="primary" disabled={!selectable} onClick={confirm}>选择此目录</button></div>
 </dialog>,document.body);
}
