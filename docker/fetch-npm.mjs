import fs from 'node:fs/promises';import {createHash} from 'node:crypto';
const lock=JSON.parse(await fs.readFile('package-lock.json','utf8'));
await fs.mkdir('inputs',{recursive:true});
const artifacts=[...new Map(Object.values(lock.packages).filter(p=>p.resolved&&p.integrity).map(p=>[p.integrity,p])).values()];
let cursor=0;
await Promise.all(Array.from({length:6},async()=>{while(cursor<artifacts.length){const a=artifacts[cursor++];if(new URL(a.resolved).origin!=='https://registry.npmjs.org')throw Error('Unexpected npm origin');const [algorithm,expected]=a.integrity.split('-');if(algorithm!=='sha512')throw Error('Expected SHA-512');const name='inputs/npm-'+Buffer.from(expected,'base64').toString('hex')+'.tgz';let data=await fs.readFile(name).catch(()=>null);if(!data){const response=await fetch(a.resolved);if(!response.ok)throw Error('npm artifact HTTP '+response.status);data=Buffer.from(await response.arrayBuffer());}if(createHash('sha512').update(data).digest('base64')!==expected)throw Error('npm integrity mismatch');await fs.writeFile(name,data);}}));
console.log('Verified '+artifacts.length+' npm tarballs');
