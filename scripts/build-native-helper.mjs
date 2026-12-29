import {spawnSync} from 'node:child_process';
import {mkdirSync,chmodSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
mkdirSync(new URL('../bin/',import.meta.url),{recursive:true,mode:0o700});
for(const name of ['db-cli',...(process.platform==='linux'?['db-publish','db-cleanup','db-personal-rclone']:[])]){
 if(!existsSync(new URL('../native/'+name+'.c',import.meta.url)))continue;
 const result=spawnSync(process.env.DB_CC||'cc',['-std=c11','-O2','-Wall','-Wextra','-Werror','native/'+name+'.c','-o','bin/'+name],{cwd:root,stdio:'inherit',shell:false});
 if(result.error||result.status!==0)throw new Error('Unable to build private helpers.');chmodSync(new URL('../bin/'+name,import.meta.url),0o700);
}
