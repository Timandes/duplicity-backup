export const rcloneTemplates={
 smb:{fields:'type = smb\nhost = 192.168.31.10\nuser = backup\npass =\n',help:'请修改服务器地址和用户名。pass 使用 rclone obscure 生成的值，也可导入后在编辑界面补充密码。'},
 s3:{fields:'type = s3\nprovider = Other\nenv_auth = false\naccess_key_id =\nsecret_access_key =\nendpoint = https://s3.example.test\n',help:'请填写 Access Key、Secret Key 和服务地址；按服务商要求补充 region。'},
 sftp:{fields:'type = sftp\nhost = 192.168.31.10\nuser = backup\nport = 22\npass =\nknown_hosts =\n',help:'请修改服务器地址和账号，并填写独立核对的 known_hosts 主机密钥。pass 使用 rclone obscure 生成的值，也可导入后补充密码。'},
 webdav:{fields:'type = webdav\nurl = https://dav.example.test/\nvendor = other\nuser = backup\npass =\n',help:'请修改 WebDAV 地址和账号。pass 使用 rclone obscure 生成的值，也可导入后在编辑界面补充密码。'},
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
