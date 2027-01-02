import fs from 'node:fs/promises';
import {join} from 'node:path';

// Minimal service payload, intentionally without node_modules or the server model.
export async function copyService(target){
 for(const file of ['backup-service.mjs','backup-processes.mjs','backup-entity-validation.mjs','backup-openwrt-model.mjs']){
  await fs.copyFile(file,join(target,'server',file));
 }
}
