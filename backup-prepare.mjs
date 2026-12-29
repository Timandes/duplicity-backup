/** Root lifecycle preparation only. No user-supplied paths or content reads. */
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join,relative,isAbsolute} from 'node:path';
if(process.platform!=='linux'||process.getuid()!==0||process.env.TRIM_APPNAME!=='duplicity-backup')throw Error('Invalid preparation context');
const command=(path,args)=>execFileSync(path,args,{env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},encoding:'utf8',timeout:2500}).trim();
const uid=Number(command('/usr/bin/id',['-u','duplicity-backup'])),group=command('/usr/bin/getent',['group','duplicity-backup']).split(':'),gid=Number(group[2]);
if(!Number.isSafeInteger(uid)||uid<=0||!Number.isSafeInteger(gid)||gid<=0)throw Error('Invalid application account');
const keys=[['TRIM_PKGVAR','var'],['TRIM_PKGETC','etc'],['TRIM_PKGHOME','home'],['TRIM_PKGTMP','tmp']];
const target=await fs.realpath('/var/apps/duplicity-backup/target'),roots=[];
const within=(a,b)=>{const r=relative(a,b);return r===''||r!=='..'&&!r.startsWith('../')&&!isAbsolute(r);};
for(const [key,name] of keys){
 const root=await fs.realpath(process.env[key]),mapped=await fs.realpath('/var/apps/duplicity-backup/'+name);
 if(root!==mapped||root==='/'||within(root,target)||within(target,root)||roots.some(p=>within(root,p)||within(p,root)))throw Error('Invalid private root');roots.push(root);
}
const flags=0x200000|constants.O_NOFOLLOW|constants.O_CLOEXEC; // Linux O_PATH
let skipped=0;
const eligible=(st,device)=>st.dev===device&&[0,uid].includes(st.uid)&&!st.isSymbolicLink()&&(st.isDirectory()||(st.isFile()||st.isSocket())&&st.nlink===1);
async function normalize(handle,device){
 const st=await handle.stat(),p='/proc/self/fd/'+handle.fd;
 if(!eligible(st,device)){skipped++;return;}
 if(st.isDirectory()){
  for(const name of await fs.readdir(p)){
   const child=await fs.open(join(p,name),flags);try{await normalize(child,device);}finally{await child.close();}
  }
 }
 // procfs magic links refer to the pinned inode, even if an entry is renamed.
 // No chmod/chown follows a user-controlled symlink or a multiply-linked file.
 await fs.chmod(p,st.isDirectory()?0o700:0o600);await fs.chown(p,uid,gid);
}
for(const root of roots){
 const handle=await fs.open(root,flags|constants.O_DIRECTORY);
 try{
  const st=await handle.stat();if(![0,uid].includes(st.uid))throw Error('Unexpected private-root owner');
  let migrate=st.uid===0;
  if(!migrate)for(const name of await fs.readdir('/proc/self/fd/'+handle.fd)){
   const child=await fs.open('/proc/self/fd/'+handle.fd+'/'+name,flags);try{const item=await child.stat();if(item.uid===0&&eligible(item,st.dev))migrate=true;}finally{await child.close();}
  }
  if(migrate)await normalize(handle,st.dev);
 }finally{await handle.close();}
}
if(skipped)console.error('Unsafe private entries were left unchanged during ownership preparation.');
