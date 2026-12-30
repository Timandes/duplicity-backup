import {rcloneFields} from '../backup-rclone-schema.mjs';

export function groupRcloneFields(type){
 const groups={required:[],optional:[],advanced:[]};
 for(const entry of Object.entries(rcloneFields[type])){
  const [,spec]=entry;if(spec.fixed)continue;
  groups[spec.required?'required':spec.advanced?'advanced':'optional'].push(entry);
 }
 return groups;
}

export function generateRemoteName(draft,existingNames=[]){
 const source=String(draft.type==='s3'?draft.endpoint??'':draft.type==='webdav'?draft.url??'':draft.host??'').trim();
 let host='';
 if(source)try{host=new URL(source.includes('://')?source:'http://'+source).hostname;}catch{}
 const slug=String(host||(draft.type==='s3'?draft.provider??'':'')).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'remote';
 const base=(draft.type+'-'+slug).slice(0,64).replace(/-+$/g,''),existing=new Set(existingNames);
 let name=base;
 for(let index=2;existing.has(name);index++){
  const suffix='-'+index;
  name=base.slice(0,64-suffix.length).replace(/-+$/g,'')+suffix;
 }
 return name;
}

export function changeRemoteName(value){return {name:value.trim()?value:'',manual:!!value.trim()};}
export function updateRemoteName(state,draft,existingNames=[]){return state.manual?state:{name:generateRemoteName(draft,existingNames),manual:false};}
