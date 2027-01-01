import fs from 'node:fs/promises';
// Explicit dependency artifacts only; never include arbitrary files in inputs/.
const lock=JSON.parse(await fs.readFile('upstream/runtime-amd64.lock.json','utf8'));
const rclone=JSON.parse(await fs.readFile('docker/rclone.lock.json','utf8'));
const npm=JSON.parse(await fs.readFile('package-lock.json','utf8'));
const npmFiles=[...new Set(Object.values(npm.packages).filter(p=>p.integrity).map(p=>'!inputs/npm-'+Buffer.from(p.integrity.split('-')[1],'base64').toString('hex')+'.tgz'))];
const rules=['**','!package.json','!package-lock.json','!*.mjs','!*.jsx','!index.html','!vite.config.js','!LICENSE','!NOTICE','!.github/','!.github/workflows/','!.github/workflows/check.yml','!licenses/','!licenses/**','!src/','!src/**','!native/','!native/**','!scripts/','!scripts/**','!tests/','!tests/**','!test-fixtures/','!test-fixtures/**','!packages/','!packages/**','!upstream/','!upstream/**','!docker/','!docker/**','!inputs/',...lock.artifacts.map(a=>'!inputs/'+a.filename),'!inputs/'+rclone.filename,...npmFiles,'**/node_modules','**/.local','**/__pycache__','**/*.pyc','**/.env','**/.env.*','**/*.sqlite','**/*.sqlite-*','**/*.pem','**/*.key'];
for(const file of ['.dockerignore','docker/Dockerfile.dockerignore'])await fs.writeFile(file,rules.join('\n')+'\n');
