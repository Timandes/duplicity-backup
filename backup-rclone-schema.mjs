const field=(label,extra={})=>({label,...extra});
export const remoteNamePattern='[A-Za-z][A-Za-z0-9_-]{0,63}';
export const validRemoteName=name=>typeof name==='string'&&new RegExp('^'+remoteNamePattern+'$').test(name);
export const rcloneSftpFixed={disable_hashcheck:'true',shell_type:'none',md5sum_command:'none',sha1sum_command:'none'};
export const manualRemoteTypes=['smb','s3','sftp','webdav'];
export const rcloneCryptFixed=Object.fromEntries(['pass_bad_blocks','no_data_encryption','show_mapping','server_side_across_configs'].map(key=>[key,'false']));
export const rcloneFields={
 s3:{provider:field('S3 提供商'),env_auth:field('环境认证',{fixed:'false'}),endpoint:field('HTTPS Endpoint'),region:field('区域'),access_key_id:field('Access Key',{secret:true}),secret_access_key:field('Secret Key',{secret:true}),session_token:field('Session Token',{secret:true,advanced:true}),location_constraint:field('Location Constraint',{advanced:true}),acl:field('ACL',{advanced:true}),storage_class:field('存储类型',{advanced:true}),force_path_style:field('Force Path Style',{advanced:true}),no_check_bucket:field('No Check Bucket',{advanced:true}),server_side_encryption:field('服务端加密',{advanced:true})},
 webdav:{url:field('WebDAV HTTPS 地址',{required:true}),vendor:field('服务商',{advanced:true}),user:field('用户名'),pass:field('密码',{secret:true,obscure:true}),bearer_token:field('Bearer Token',{secret:true,advanced:true})},
 smb:{host:field('服务器地址',{required:true}),user:field('用户名'),pass:field('密码',{secret:true,obscure:true}),domain:field('域',{advanced:true}),port:field('端口',{advanced:true})},
 sftp:{host:field('服务器地址',{required:true}),user:field('用户名'),pass:field('密码',{secret:true,obscure:true}),port:field('端口',{advanced:true}),known_hosts:field('SSH known_hosts 主机密钥行',{required:true,max:16384}),...Object.fromEntries(Object.entries(rcloneSftpFixed).map(([key,fixed])=>[key,{fixed}]))},
 alias:{remote:field('引用 Remote 路径',{required:true})},
 crypt:{remote:field('引用 Remote 路径',{required:true}),password:field('加密密码',{required:true,secret:true,obscure:true}),password2:field('加密盐密码',{secret:true,obscure:true}),filename_encryption:field('文件名加密'),directory_name_encryption:field('目录名加密'),filename_encoding:field('文件名编码',{advanced:true}),suffix:field('文件名后缀',{advanced:true}),strict_names:field('严格文件名检查',{advanced:true}),...Object.fromEntries(Object.entries(rcloneCryptFixed).map(([key,fixed])=>[key,{fixed}]))},
 union:{upstreams:field('上游 Remote 列表',{required:true}),action_policy:field('修改策略'),create_policy:field('创建策略'),search_policy:field('读取策略'),cache_time:field('缓存秒数',{advanced:true}),min_free_space:field('最小空闲空间',{advanced:true})},
 combine:{upstreams:field('目录与 Remote 映射',{required:true})},
};

// rclone v1.76.1 backend/union/policy and backend/crypt options.
const policies=new Set(['all','epall','ff','epff','lfs','eplfs','mfs','epmfs','lus','eplus','rand','eprand','newest']);
export function inspectRcloneSection(name,fields){
 const invalid={importable:false,ready:false,reason:'invalid_rclone_config'};
 const schema=Object.hasOwn(rcloneFields,fields?.type)?rcloneFields[fields.type]:null;
 if(!validRemoteName(name)||!schema||Object.keys(fields).some(k=>k!=='type'&&!Object.hasOwn(schema,k)))return invalid;
 for(const [key,value] of Object.entries(fields)){
  if(typeof value!=='string'||/[\x00-\x1f\x7f]/.test(value)||!manualRemoteTypes.includes(fields.type)&&value.length>(schema[key]?.max??4096))return invalid;
  if(schema[key]?.fixed&&value!==schema[key].fixed&&!(fields.type==='s3'&&key==='env_auth'&&value===''))return invalid;
 }
 for(const key of ['url','endpoint'])if(fields[key]){
  try{const u=new URL(fields[key]);if(u.protocol!=='https:'||u.username||u.password)return invalid;}catch{return invalid;}
 }
 if(['sftp','smb'].includes(fields.type)&&fields.host&&!/^[A-Za-z0-9.:[\]\-]+$/.test(fields.host))return invalid;
 if(fields.type==='crypt'){
  for(const key of ['directory_name_encryption','strict_names'])if(fields[key]&&!['true','false'].includes(fields[key]))return invalid;
  if(fields.filename_encryption&&!['standard','obfuscate','off'].includes(fields.filename_encryption))return invalid;
  if(fields.filename_encoding&&!['base32','base64','base32768'].includes(fields.filename_encoding))return invalid;
  if(fields.suffix&&/[\\/]/.test(fields.suffix))return invalid;
 }
 if(fields.type==='union'){
  for(const key of ['action_policy','create_policy','search_policy'])if(fields[key]&&!policies.has(fields[key].toLowerCase()))return invalid;
  if(fields.cache_time&&(!/^\d+$/.test(fields.cache_time)||!Number.isSafeInteger(Number(fields.cache_time))))return invalid;
  if(fields.min_free_space&&!/^(?:\d+(?:\.\d+)?)(?:[kKmMgGtTpPeE](?:i[bB]?|[bB])?|[bB])?$/.test(fields.min_free_space))return invalid;
 }
 const ready=Object.entries(schema).every(([key,spec])=>!spec.required||!!fields[key]);
 return {importable:true,ready,reason:ready?'':'rclone_not_ready'};
}
