import {createHash} from 'node:crypto';
import {fail} from './backup-model.mjs';
const point=v=>typeof v==='string'&&/^\d{8}T\d{6}Z$/.test(v);
export const collectionDigest=points=>createHash('sha256').update(JSON.stringify(points)).digest('hex');
export function parseRetentionFrame(text){
 const frames=text.split('\n').filter(l=>l.startsWith('DB_RETENTION_V1 '));
 if(frames.length!==1)fail('invalid_collections',502);let p;try{p=JSON.parse(frames[0].slice(16));}catch{fail('invalid_collections',502);}
 if(!p||p.version!==1||!Array.isArray(p.chains)||!Array.isArray(p.points)||!p.points.every(point)||new Set(p.points).size!==p.points.length)fail('invalid_collections',502);
 const deleted=new Set();for(const c of p.chains){if(!c||!point(c.id)||!Array.isArray(c.points)||!c.points.length||c.points[0]!==c.id)fail('invalid_collections',502);for(const id of c.points){if(!point(id)||!p.points.includes(id)||deleted.has(id))fail('invalid_collections',502);deleted.add(id);}}
 if(p.points.length&&deleted.has([...p.points].sort().at(-1)))fail('invalid_collections',502);
 return p;
}
