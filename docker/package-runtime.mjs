import fs from 'node:fs/promises';import {join} from 'node:path';
const dest='/opt/application';await fs.mkdir(join(dest,'docker'),{recursive:true});
for(const name of await fs.readdir('.'))if(name.startsWith('backup-')&&name.endsWith('.mjs')&&!name.endsWith('.test.mjs'))await fs.copyFile(name,join(dest,name));
for(const name of ['package.json','LICENSE','NOTICE'])await fs.copyFile(name,join(dest,name));
for(const name of ['entrypoint','runtime','mounts','authorization','proxy','healthcheck'])await fs.copyFile('docker/'+name+'.mjs',join(dest,'docker',name+'.mjs'));
await fs.cp('dist-fnos',join(dest,'dist-fnos'),{recursive:true});await fs.cp('licenses',join(dest,'licenses'),{recursive:true});await fs.mkdir(join(dest,'bin'));for(const name of ['db-cli','db-publish','db-cleanup']){await fs.copyFile('bin/'+name,join(dest,'bin',name));await fs.chmod(join(dest,'bin',name),0o755);}
