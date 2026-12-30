const field=(label,extra={})=>({label,...extra});
export const remoteNamePattern='[A-Za-z][A-Za-z0-9_-]{0,63}';
export const validRemoteName=name=>typeof name==='string'&&new RegExp('^'+remoteNamePattern+'$').test(name);
export const rcloneSftpFixed={disable_hashcheck:'true',shell_type:'none',md5sum_command:'none',sha1sum_command:'none'};
export const rcloneFields={
 s3:{provider:field('S3 提供商'),env_auth:field('环境认证',{fixed:'false'}),endpoint:field('HTTPS Endpoint'),region:field('区域'),access_key_id:field('Access Key',{secret:true}),secret_access_key:field('Secret Key',{secret:true}),session_token:field('Session Token',{secret:true,advanced:true}),location_constraint:field('Location Constraint',{advanced:true}),acl:field('ACL',{advanced:true}),storage_class:field('存储类型',{advanced:true}),force_path_style:field('Force Path Style',{advanced:true}),no_check_bucket:field('No Check Bucket',{advanced:true}),server_side_encryption:field('服务端加密',{advanced:true})},
 webdav:{url:field('WebDAV HTTPS 地址',{required:true}),vendor:field('服务商',{advanced:true}),user:field('用户名'),pass:field('密码',{secret:true,obscure:true}),bearer_token:field('Bearer Token',{secret:true,advanced:true})},
 smb:{host:field('服务器地址',{required:true}),user:field('用户名'),pass:field('密码',{secret:true,obscure:true}),domain:field('域',{advanced:true}),port:field('端口',{advanced:true})},
 sftp:{host:field('服务器地址',{required:true}),user:field('用户名'),pass:field('密码',{secret:true,obscure:true}),port:field('端口',{advanced:true}),known_hosts:field('SSH known_hosts 主机密钥行',{required:true,max:16384}),...Object.fromEntries(Object.entries(rcloneSftpFixed).map(([key,fixed])=>[key,{fixed}]))},
};
