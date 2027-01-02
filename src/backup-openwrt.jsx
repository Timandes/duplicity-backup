import React,{useEffect,useRef,useState} from 'react';
import {RequiredMark,ErrorBox} from './backup-ui.jsx';
export function readOpenWrtConnection(fields){
 const connection={host:fields.ssh_host,port:Number(fields.ssh_port||22),username:'root',auth:fields.ssh_auth};
 for(const [key,field]of [['password','ssh_password'],['privateKey','ssh_privateKey'],['passphrase','ssh_passphrase'],['knownHosts','ssh_knownHosts']])if(fields[field])connection[key]=fields[field];
 return connection;
}
export function OpenWrtFields({connection={},type,onDirty=()=>{}}){
 const [host,setHost]=useState(connection.host??''),[port,setPort]=useState(connection.port??22),[auth,setAuth]=useState(connection.auth??'password');
 const [replace,setReplace]=useState(false),[replaceHostKey,setReplaceHostKey]=useState(false);
 const sameEndpoint=host===connection.host&&Number(port)===connection.port;
 const retained=sameEndpoint&&auth===connection.auth&&connection.credentialConfigured&&!replace;
 const retainedHostKey=sameEndpoint&&connection.hostKeyConfigured&&!replaceHostKey;
 return <div onChange={onDirty}>
  <p className="caption">{type==='openwrt-dhcp-static'?'备份与恢复原生 DHCP 静态绑定，包含主机名、多 MAC、租期和标签引用；不含 ethers 文件或插件生成的绑定。':'备份与恢复 OpenWrt 原生主机名记录（域名 → IP）；不含 hosts 文件或代理插件规则。'}</p>
  <label>SSH主机<RequiredMark/><input name="ssh_host" aria-label="SSH主机" required maxLength="253" value={host} onChange={e=>setHost(e.target.value)} placeholder="IP 或域名" autoComplete="off"/></label>
  <label>SSH端口<input name="ssh_port" aria-label="SSH端口" type="number" required min="1" max="65535" step="1" value={port} onChange={e=>setPort(e.target.value)}/></label>
  <label>SSH用户名<input aria-label="SSH用户名" readOnly value="root"/></label>
  <label>SSH认证方式<select name="ssh_auth" aria-label="SSH认证方式" value={auth} onChange={e=>setAuth(e.target.value)}><option value="password">密码</option><option value="private-key">私钥</option></select></label>
  {retained?<div className="note">登录凭据已保存，留用现有凭据。<button type="button" className="link" onClick={()=>{setReplace(true);onDirty();}}>更换登录凭据</button></div>:auth==='password'?<label>SSH密码<RequiredMark/><input name="ssh_password" aria-label="SSH密码" type="password" required maxLength="4096" autoComplete="new-password"/></label>:<>
   <label>SSH私钥<RequiredMark/><textarea name="ssh_privateKey" aria-label="SSH私钥" required maxLength="65536" spellCheck={false} autoComplete="off" placeholder="粘贴完整私钥，包含 BEGIN / END 行"/></label>
   <label>SSH私钥口令<input name="ssh_passphrase" aria-label="SSH私钥口令" type="password" maxLength="4096" autoComplete="new-password"/><span className="hint">私钥已加密时填写。</span></label>
  </>}
  {retainedHostKey?<div className="note">SSH主机密钥已保存。<button type="button" className="link" onClick={()=>{setReplaceHostKey(true);onDirty();}}>更换主机密钥</button></div>:<label>SSH主机密钥<RequiredMark/><textarea name="ssh_knownHosts" aria-label="SSH主机密钥" required maxLength="16384" spellCheck={false} autoComplete="off" placeholder="填写已核对的 known_hosts 主机公钥行"/><span className="hint">首次配置必填，用于核验设备身份。非 22 端口使用 [主机]:端口 的记录。</span></label>}
 </div>;
}
export function OpenWrtRestoreExecution({onPreview,onConfirm,onCancel,busy}){
 const [preview,setPreview]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const controller=useRef();useEffect(()=>()=>controller.current?.abort(),[]);
 async function prepare(){
  controller.current?.abort();const active=new AbortController();controller.current=active;setLoading(true);setError('');setPreview(null);
  try{const value=await onPreview(active.signal);if(!active.signal.aborted)setPreview(value);}catch(e){if(!active.signal.aborted)setError(e.code??'transport_failed');}finally{if(!active.signal.aborted)setLoading(false);}
 }
 return <><p className="note warning">恢复时替换对应类别全部记录，其他配置与服务启停状态保持原样。</p>
  {!preview?<button type="button" disabled={busy||loading} onClick={prepare}>{loading?'正在预检…':'预检恢复'}</button>:<div className="summary"><b>{preview.category==='dhcp-host'?'OpenWrt DHCP静态绑定（SSH）':'OpenWrt DNS静态解析（SSH）'}</b><dl className="kv"><dt>目标主机</dt><dd>{preview.host}</dd><dt>固定恢复点</dt><dd>{preview.point}</dd></dl><p>将用备份中的 {preview.sourceCount} 条记录替换目标 {preview.targetCount} 条记录</p>{preview.sourceCount===0&&<p className="note warning">将清空本类别全部记录。</p>}<p className="caption">hosts、ethers 文件及插件配置均保持原样。确认有效期 5 分钟；目标或备份变化后需重新预检。</p></div>}
  <ErrorBox code={error}/><div className="panel-footer"><button type="button" disabled={busy} onClick={onCancel}>取消</button>{preview&&<button className="primary" disabled={busy||loading} onClick={()=>onConfirm(preview.token)}>确认替换并恢复</button>}</div>
 </>;
}
