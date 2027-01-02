const messages={execution_capability_unavailable:'当前来源、处理器与目标无法直接读取或流式衔接。Duplicity 目前只支持单目录根挂载；不会复制来源或创建中间产物。',rclone_encrypted_config:'配置文件已加密，请先用你自己的 rclone 解密并导出明文，再导入应用。',rclone_changed:'rclone 配置已变化，请刷新并重新打开操作。',rclone_conflict:'存在同名 Remote，请明确确认替换。',rclone_remote_missing:'所选 Remote 已不存在，请刷新配置。',rclone_not_ready:'Remote 配置不完整，请补充必填字段及 SSH 主机密钥。',rclone_in_use:'Remote 仍被备份目标引用，无法删除。',invalid_gateway_identity:'请从飞牛桌面以管理员身份打开应用。',administrator_required:'需要飞牛管理员权限。',same_origin_required:'同源校验未通过，请重新打开应用。',authorization_required:'缺少共享授权或访问权限，请在应用设置中授权目录后刷新。',authorization_unavailable:'无法检查飞牛共享授权。',invalid_target:'请检查目标地址和凭据字段。',invalid_rclone_config:'rclone 配置不受支持：仅接受 S3、SFTP、WebDAV、SMB 网络后端及允许的字段。',invalid_path:'请填写共享内的有效相对路径。',invalid_task:'任务配置不完整。',invalid_options:'请检查卷大小、全量周期和加密设置。',credential_missing:'请填写加密口令或保留已保存的口令。',target_in_use:'目标仍被任务引用，无法删除。',target_changed:'目标已变化，请刷新后重试。',task_changed:'任务已变化，请刷新后重新确认。',operation_busy:'已有操作在运行，请稍后再试。',operation_interrupted:'操作已中断，请核对运行记录。',target_exists:'恢复目录已存在，请选择一个新目录。',unsafe_path:'路径包含链接、越界或特殊文件，已拒绝操作。',nested_repository:'来源与本地备份目标不能相互包含，请选择独立目录。',cli_unavailable:'包内 duplicity 不可用或版本不匹配。',rclone_unavailable:'系统 rclone 不可用，无法使用该目标。',cli_failed:'备份命令执行失败，请检查配置、网络与权限。',cli_auth_failed:'认证或解密失败，请检查凭据。',cli_permission_denied:'备份目标拒绝访问。',cli_tls_failed:'TLS 或 SSH 主机身份验证失败，请核对证书或主机密钥。',cli_timeout:'操作超时，请检查运行状态后重试。',insufficient_space:'可用空间不足，操作已中止。',invalid_collections:'无法识别完整备份链，已停止恢复操作。',snapshot_not_allowed:'所选恢复点已不可用，请重新读取。',filesystem_denied:'没有访问目录或文件的权限。',platform_unsupported:'共享目录操作需要 Linux fnOS 环境。',storage_unavailable:'无法安全访问应用私有存储。',publication_uncertain:'恢复目录可能已经发布，请先核对目标文件。',transport_failed:'未收到有效结果，请刷新运行状态后再操作。',read_only:'当前为只读预览，请从飞牛桌面打开应用。'};
Object.assign(messages,{personal_rclone_unavailable:'个人配置读取组件不可用，请确认已安装支持此功能的版本；也可使用其他导入方式。',personal_rclone_missing:'个人配置已不存在，请重新查找。',invalid_rclone_source:'配置来源无效，请重新选择。',rclone_source_expired:'来源预览已过期或不属于当前用户，请重新预览。',rclone_source_changed:'来源文件已变化，请返回并重新预览后导入。'});
Object.assign(messages,{schedule_changed:'计划已更改，旧排队项已取消。',invalid_schedule:'请检查计划、时区与 Cron 表达式。',invalid_execution:'执行设置无效。',invalid_settings:'定时并发须为 1–8。',invalid_retention:'请填写有效完整链数量或年龄。',retention_changed:'预览已失效，请重新预览。',retention_uncertain:'清理结果待核对；备份已成功，不自动重试。',run_not_found:'执行已结束或不存在，请刷新。'});
Object.assign(messages,{invalid_scan_network:'请填写有效的 IPv4 网段（/16 至 /32），例如 192.168.1.0/24。',invalid_scan_port:'扫描端口须为 1–65535 的整数。',scan_changed:'当前扫描轮次已改变，请等待状态刷新后重试。'});
Object.assign(messages,{remote_directory_missing:'找不到这个目录，请返回上级或继续手填路径。',invalid_directory_listing:'无法识别远端目录列表，请重试。',directory_listing_limit:'目录列表超过读取上限，请先填写更具体的路径再浏览。',directory_browse_busy:'正在读取的远端目录过多，请稍后重试。'});
export const message=code=>messages[code]??'操作未完成，请刷新后重试。';
export const stateName=state=>({idle:'尚未运行',running:'正在运行',queued:'等待执行',stopping:'正在停止',canceled:'已取消',skipped:'已跳过',succeeded:'成功',failed:'失败',interrupted:'已中断'}[state]??'状态未知');
Object.assign(messages,{
 configuration_instance_changed:'应用配置已切换，请核对当前配置并重新打开操作。',
 invalid_source:'请检查来源名称、共享和路径。',source_in_use:'来源仍被任务引用，请先解除关联。',source_changed:'来源已变化，请核对后重新编辑。',source_not_found:'来源不存在，请重新选择。',
 invalid_processor:'请检查处理器名称和各项设置。',processor_in_use:'处理器仍被任务或处理链引用，请先解除关联。',processor_changed:'处理器已变化，请核对后重新编辑。',processor_not_found:'找不到引用的处理器，请重新选择。',
 processor_cycle:'处理链不能直接或间接引用自身。',processor_limit:'处理链最多展开 64 个节点，嵌套最多 12 层。',incompatible_processor:'输入与输出不匹配，请检查处理顺序和目标类型。',path_conflict:'挂载路径不能重复或互相包含。',
 download_not_found:'下载已过期或不可用，请重新执行任务。',size_limit:'文件或解压后的内容过大，无法处理。',invalid_package:'口令不正确或配置包无效。',import_expired:'配置预览已过期，请重新上传。',maintenance_active:'正在替换配置，请稍后再试。',configuration_restore_failed:'导入未完成，请检查当前配置和存储状态。',configuration_changed:'当前配置已变化，请重新预览。',cleanup_failed:'创建任务失败，部分辅助定义未能移除，请检查来源、处理器和目标列表。',
 task_in_use:'恢复点来源或历史恢复任务代次仍引用此任务，请先检查关联的来源和恢复任务。',invalid_retention:'请检查完整链、文件数量或清理年龄。'
});
let csrf='';
// The CSRF proof belongs to the session. The configuration precondition
// belongs to the snapshot that opened this operation, including all retries.
export function requestFor(instance){
 return (path,options)=>request(path,{...options,instance});
}
async function request(path,{method='GET',body,signal,upload=false,download=false,instance}={}){
 const bootstrap=method==='GET'&&['status','config/import/status'].includes(path);
 if(!bootstrap&&!instance)throw Object.assign(Error(),{code:'configuration_instance_changed'});
 let response,result;
 try{
  response=await fetch('./api/'+path,{method,signal,mode:'same-origin',redirect:'error',cache:'no-store',
   headers:bootstrap?undefined:{'X-DB-Instance':instance,...(method==='GET'?{}:{
    'Content-Type':upload?'application/octet-stream':'application/json','X-DB-CSRF':csrf})},
   body:method==='GET'?undefined:upload?body:JSON.stringify(body)});
  if(download&&response.ok){
   if(response.headers.get('Content-Type')?.split(';')[0]!=='application/octet-stream')throw Error();
   return await response.blob();
  }
  result=await response.json();
 }catch(error){if(signal?.aborted)throw error;throw Object.assign(new Error(message('transport_failed')),{code:'transport_failed'});}
 if(!response.ok)throw Object.assign(new Error(message(result.error)),{code:result.error});
 if(path==='status')csrf=response.headers.get('X-DB-CSRF')??'';
 return result;
}
export async function downloadArtifact(request,{downloadToken,fileName}){
 const blob=await request('download',{method:'POST',body:{token:downloadToken},download:true});
 const anchor=document.createElement('a');
 anchor.href=URL.createObjectURL(blob);anchor.download=fileName;anchor.click();
 setTimeout(()=>URL.revokeObjectURL(anchor.href),60000);
}

// Each helper is an ordinary independent definition. Only roll back definitions
// whose creation this request observed. The server also checks revision and references.
export async function createWithDefinitions(request,build){
 const created=[];
 const add=async(path,name,type,ext={})=>{
  const item=await request(path,{method:'POST',body:{name,type,ext:{schemaVersion:1,...ext}}});
  created.push({path,item});
  return item;
 };
 try{return await request('tasks',{method:'POST',body:await build(add)});}
 catch(error){
  let incomplete=false;
  for(const {path,item} of created.reverse()){
   try{await request(path+'/'+item.id,{method:'DELETE',body:{expectedRevision:item.revision}});}
   catch{incomplete=true;}
  }
  if(incomplete)throw Object.assign(Error(),{code:'cleanup_failed'});
  throw error;
 }
}
export function createRestore(request,data,panel,{shareId,destination,point,targetId}){
 const {taskId:sourceTaskId,generationId}=panel;
 return createWithDefinitions(request,async add=>{
  const source=data.sources.find(s=>s.type==='duplicity-point'&&s.ext.sourceTaskId===sourceTaskId&&s.ext.generationId===generationId&&s.ext.point===point)
   ??await add('sources','恢复点 '+point,'duplicity-point',{sourceTaskId,generationId,point});
  const processor=data.processors.find(p=>p.type==='nop')??await add('processors','直接传递','nop');
  const target=targetId?data.targets.find(t=>t.id===targetId):data.targets.find(t=>t.type==='directory'&&t.ext.shareId===shareId&&t.ext.path===destination)
   ??await add('targets','','directory',{shareId,path:destination,mode:'create-new'});
  if(!target)throw Object.assign(Error(),{code:'invalid_target'});
  return {type:'restore',name:'恢复'+point,processorId:processor.id,targetId:target.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}};
 });
}

export const rcloneConnectionMessage=code=>({invalid_path:'请输入有效的远端相对路径，留空测试根目录。',rclone_path_missing:'测试路径不存在或不是目录，请检查路径。',cli_failed:'连接测试失败，请检查配置、网络与权限。',cli_auth_failed:'远端认证失败，请检查已保存的凭据。',cli_permission_denied:'没有列举该路径的权限；可填写有权限的具体路径重试。',cli_tls_failed:'TLS 或 SSH 主机身份验证失败，请核对证书或主机密钥。',cli_timeout:'连接测试超时（最多 30 秒），请检查网络或缩小测试目录后重试。',operation_interrupted:'连接测试已取消。',rclone_unavailable:'rclone 程序不可用，无法测试连接。'}[code]??message(code));

Object.assign(messages,{
 rclone_snapshot_too_large:'完整 Remote 配置链或历史凭据更新超过 64 KiB，请缩减配置后重试。',
 remote_directory_unverifiable:'无法确认此目录是否存在，请检查路径或手动填写。',
 invalid_rclone_reference:'组合 Remote 引用无效，请使用应用管理的 Remote 名称和路径。',
 rclone_dependency_missing:'组合 Remote 缺少依赖，请选择所需 Remote 一同导入或补齐配置。',
 rclone_dependency_cycle:'Remote 之间存在循环引用，请修改引用关系。',
 rclone_in_use:'Remote 仍被其他 Remote 或备份目标引用，无法删除。',
 invalid_rclone_config:'rclone 配置不受支持：仅接受 S3、SFTP、WebDAV、SMB、crypt、alias、union、combine 及允许的字段。'
});

Object.assign(messages,{invalid_openwrt_connection:'请填写 SSH 主机、认证凭据和已核对的主机密钥。',invalid_openwrt_configuration:'OpenWrt 配置格式无效、字段不支持或恢复类别不匹配。',openwrt_unsupported:'设备缺少受支持的 OpenWrt、UCI 或 dnsmasq 能力。',openwrt_host_key_mismatch:'SSH 主机密钥不匹配，请通过可信渠道核对设备身份。',openwrt_auth_failed:'SSH root 认证失败，请检查密码、私钥和私钥口令。',openwrt_connection_failed:'SSH 连接或读取失败，请检查地址、端口和网络。',openwrt_uncommitted_changes:'设备存在尚未提交的 DHCP/DNS 修改，请先处理后重试。',openwrt_dependency_mismatch:'目标缺少兼容的标签策略或 DNS 实例；未修改任何配置。',openwrt_target_changed:'备份或目标配置已变化，请重新预检并确认。',openwrt_recovery_required:'设备有未完成的恢复操作，请核对 /etc/config/.duplicity-openwrt-lock 中的恢复状态。',openwrt_restore_uncertain:'恢复结果待核对。请先检查设备配置和服务状态，不要直接重试。',openwrt_rollback_failed:'恢复失败且回退未能确认，请核对设备与受限回退材料。',openwrt_restore_rolled_back:'恢复验证失败，已回退到执行前配置。',openwrt_confirmation_required:'请先预检恢复并确认替换条数。',openwrt_confirmation_expired:'恢复确认已过期或不可复用，请重新预检。'});
