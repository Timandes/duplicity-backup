// Shared target names and path validation; no server-only dependencies.
export function fail(code,status=400){throw Object.assign(new Error(code),{code,status});}
export function keys(value,allowed,code='invalid_target'){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))fail(code);
}
export function text(value,{empty=false,max=1024,code='invalid_target'}={}){
 if(typeof value!=='string'||value.length>max||(!empty&&!value.trim())||/[\x00-\x1f\x7f]/.test(value))fail(code);return value;
}
export function relativePath(value,{empty=true}={}){
 text(value,{empty,code:'invalid_path'});if(value&&value.split('/').some(p=>!p||p==='.'||p==='..'||p.startsWith('-'))||/[\\:]/.test(value))fail('invalid_path');return value;
}
export function remoteDirectoryPath(value){relativePath(value);if(/['%?#]/.test(value))fail('invalid_path');return value;}
export function optionalName(value,{code='invalid_target'}={}){return text(value===undefined?'':value,{empty:true,max:260,code}).trim();}
export function defaultTargetName(target,shareLabel=target.shareId){
 const location=target.kind==='local'?[shareLabel,target.path].filter(Boolean).join('/'):target.kind==='rclone'?target.remote+':/'+(target.path??''):target.url;
 return (location||'备份目标').slice(0,260);
}
