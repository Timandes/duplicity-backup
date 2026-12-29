import {fail} from './backup-model.mjs';
function time(value){
 const m=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);if(!m)fail('invalid_collections',502);
 const iso=`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`,d=new Date(iso);if(!Number.isFinite(d.getTime())||d.toISOString()!==iso)fail('invalid_collections',502);return iso;
}
/** Strict Duplicity 3.2.2 machine frames. Worker also audits remote manifests. */
export function parseCollections(output){
 if(!output.endsWith('\n\n')||/(?:^|\n\n)(?:WARNING 5(?: |\n)|ERROR |CRITICAL )/.test(output))fail('invalid_collections',502);
 const records=output.split('\n\n').filter(s=>/^INFO 3(?: |\n)/.test(s));if(!records.length)fail('invalid_collections',502);
 const lines=records.at(-1).split('\n').slice(1).filter(l=>!l.startsWith('.'));
 let phase=0,chain=null,last=0;const points=[],ids=new Set();
 for(const line of lines){
  if(/^backend \S+$/.test(line)&&phase===0){phase=1;continue;}
  if(/^archive-dir .+$/.test(line)&&phase===1){phase=2;continue;}
  if(/^chain-(?:complete|no-sig \d+)$/.test(line)&&[2,3].includes(phase)&&chain!=='pending'){phase=3;chain='pending';last=0;continue;}
  if(/^orphaned-sets-num \d+$/.test(line)&&[2,3].includes(phase)&&chain!=='pending'){phase=4;chain=null;continue;}
  if(line==='incomplete-sets-num 0'&&phase===4){phase=5;continue;}
  const m=/^ (full|inc) (\d{8}T\d{6}Z) ([1-9]\d*) (enc|noenc)$/.exec(line);
  if(m&&phase===3){
   if(!chain||chain==='pending'&&m[1]!=='full'||chain!=='pending'&&m[1]==='full')fail('invalid_collections',502);
   const iso=time(m[2]),epoch=Date.parse(iso);if(epoch<=last||ids.has(m[2]))fail('invalid_collections',502);if(m[1]==='full')chain=m[2];last=epoch;ids.add(m[2]);points.push({id:m[2],time:iso,type:m[1]==='full'?'full':'incremental',chain,encrypted:m[4]==='enc'});continue;
  }
  if(line.trim())fail('invalid_collections',502);
 }
 if(phase!==5)fail('invalid_collections',502);return points;
}
