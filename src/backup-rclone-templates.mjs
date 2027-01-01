export const rcloneTemplates={
 smb:{fields:'type = smb\nhost = 192.168.31.10\nuser = backup\npass =\n',help:'请修改服务器地址和用户名。pass 使用 rclone obscure 生成的值，也可导入后在编辑界面补充密码。'},
 s3:{fields:'type = s3\nprovider = Other\nenv_auth = false\naccess_key_id =\nsecret_access_key =\nendpoint = https://s3.example.test\n',help:'请填写 Access Key、Secret Key 和服务地址；按服务商要求补充 region。'},
 sftp:{fields:'type = sftp\nhost = 192.168.31.10\nuser = backup\nport = 22\npass =\nknown_hosts =\n',help:'请修改服务器地址和账号，并填写独立核对的 known_hosts 主机密钥。pass 使用 rclone obscure 生成的值，也可导入后补充密码。'},
 webdav:{fields:'type = webdav\nurl = https://dav.example.test/\nvendor = other\nuser = backup\npass =\n',help:'请修改 WebDAV 地址和账号。pass 使用 rclone obscure 生成的值，也可导入后在编辑界面补充密码。'},
 crypt:{fields:'type = crypt\nremote = base_remote:encrypted\npassword =\npassword2 =\n',help:'将 base_remote 替换为已有或一同导入的 Remote。密码和盐填写 rclone obscure 值，也可导入后在编辑界面补充。'},
 alias:{fields:'type = alias\nremote = base_remote:archive\n',help:'将 base_remote 替换为已有或一同导入的 Remote，并填写引用路径。'},
 union:{fields:'type = union\nupstreams = base_remote:primary base_remote:secondary\n',help:'填写至少两个上游路径，带空格的完整上游项使用双引号包裹；顺序与只读等标记保留。'},
 combine:{fields:'type = combine\nupstreams = archive=base_remote:archive media=base_remote:media\n',help:'填写“子目录=Remote:路径”映射。子目录不能重复，Target 路径可选择对应子目录。'},
};

export function appendRcloneTemplate(config,type){
 if(!Object.hasOwn(rcloneTemplates,type))throw Object.assign(Error('invalid_rclone_config'),{code:'invalid_rclone_config'});
 const names=new Set();
 for(const line of config.split('\n')){const match=/^\[([^\]]+)\](?:\s*[#;].*)?$/.exec(line.trim());if(match)names.add(match[1].trim());}
 const base=type+'_remote';let name=base,index=2;while(names.has(name))name=base+'_'+index++;
 const prefix=config+(config&&!config.endsWith('\n\n')?(config.endsWith('\n')?'\n':'\n\n'):'');
 const next=prefix+'['+name+']\n'+rcloneTemplates[type].fields;
 if(new TextEncoder().encode(next).length>65536)throw Object.assign(Error('size_limit'),{code:'size_limit'});
 return {config:next,name,selectionStart:prefix.length+1,selectionEnd:prefix.length+1+name.length};
}
