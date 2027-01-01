// Pure rclone INI format; shared by validation and UI helpers.
const fail=code=>{throw Object.assign(new Error(code),{code,status:400});};
export const serializeRclone=sections=>[...sections].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,fields])=>'['+name+']\n'+Object.entries(fields).sort(([a],[b])=>a==='type'?-1:b==='type'?1:a<b?-1:a>b?1:0).map(([key,value])=>key+' = '+value+'\n').join('')).join('\n');
export function parseRcloneFile(input,{maxBytes=65536}={}){
 if(typeof input==='string'&&input.replace(/^\ufeff/,'').startsWith('RCLONE_ENCRYPT_V'))fail('rclone_encrypted_config');
 if(typeof input!=='string'||!input.isWellFormed()||new TextEncoder().encode(input).length>maxBytes||/[\x00]/.test(input))fail('invalid_rclone_config');
 const sections=new Map();let fields;
 for(const raw of input.replace(/^\ufeff/,'').replace(/\r\n/g,'\n').split('\n')){
  const line=raw.trim();if(!line||line.startsWith('#')||line.startsWith(';'))continue;
  const section=/^\[([^\]\x00-\x1f\x7f]+)\]$/.exec(line);
  if(section){if(sections.has(section[1]))fail('invalid_rclone_config');fields=Object.create(null);sections.set(section[1],fields);continue;}
  const field=/^([a-z][a-z0-9_]*)\s*=\s*(.*)$/.exec(line);
  if(!fields||!field||Object.hasOwn(fields,field[1])||/[\x00-\x1f\x7f]/.test(field[2]))fail('invalid_rclone_config');fields[field[1]]=field[2];
 }
 return sections;
}
