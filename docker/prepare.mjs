import fs from 'node:fs/promises';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
const py=spawnSync('python3',['-m','scripts.build_runtime','fetch','--inputs','inputs'],{stdio:'inherit'});if(py.status!==0)process.exit(py.status??1);
const lock=JSON.parse(await fs.readFile('docker/rclone.lock.json','utf8')),path='inputs/'+lock.filename;
let data=await fs.readFile(path).catch(()=>null);if(!data){const response=await fetch(lock.url);if(!response.ok)throw Error('rclone HTTP '+response.status);data=Buffer.from(await response.arrayBuffer());}
if(createHash('sha256').update(data).digest('hex')!==lock.sha256)throw Error('rclone SHA-256 mismatch');await fs.writeFile(path,data);
await import('./fetch-npm.mjs');await import('./context.mjs');
console.log('Verified build inputs and context');
