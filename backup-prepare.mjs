/** Root lifecycle preparation only. No user-supplied paths or content reads. */
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {relative,isAbsolute} from 'node:path';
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
const flags=constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW;
const handles=[];
const initialRoot=st=>st.uid===0&&[0o700,0o750,0o755,0o770,0o775].includes(st.mode&0o7777)
 &&(!(st.mode&0o020)||st.gid===0);
try{
 // Only initialize empty package-manager roots. Validate all four before
 // changing any ownership, and never open or normalize their contents.
 for(const root of roots){
  const handle=await fs.open(root,flags),path='/proc/self/fd/'+handle.fd;
  const item={handle,path};handles.push(item);
  const st=await handle.stat();
  if(st.uid===uid&&(st.mode&0o7777)===0o700)continue;
  if(!initialRoot(st)||(await fs.readdir(path)).length)
   throw Error('Unsupported private root');
  item.initialize=true;
 }
 for(const {handle,path,initialize} of handles){
  if(!initialize)continue;
  const st=await handle.stat();
  if(!initialRoot(st)||(await fs.readdir(path)).length)throw Error('Private root changed');
  await handle.chmod(0o700);await handle.chown(uid,gid);
 }
}finally{await Promise.all(handles.map(({handle})=>handle.close()));}
