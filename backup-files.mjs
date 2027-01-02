import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { ensureSpace } from './backup-space.mjs';

const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
// Linux UAPI O_PATH is not exposed by Node's fs.constants. Path anchors need
// traversal permission, not permission to enumerate protected fnOS ancestors.
const PATH_FLAGS = 0x200000 | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
const failures = new Map([
  ['invalid_path', 400], ['unsafe_path', 400], ['authorization_required', 403],
  ['filesystem_denied', 403], ['target_exists', 409], ['insufficient_space', 507],
  ['platform_unsupported', 503], ['cross_filesystem', 409], ['operation_interrupted', 409], ['publication_uncertain', 409],
]);

function failure(code) {
  return Object.assign(new Error(code), { code, status: failures.get(code) });
}

function sanitize(error) {
  if (failures.has(error?.code) && error.message === error.code) return error;
  if (error?.code === 'ELOOP' || error?.code === 'ENOTDIR') return failure('unsafe_path');
  if (error?.code === 'ENOSPC' || error?.code === 'EDQUOT') return failure('insufficient_space');
  return failure('filesystem_denied');
}

export function assertRelative(value, { allowEmpty = false } = {}) {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\\:\p{Cc}]/u.test(value)) throw failure('invalid_path');
  if (value === '' && allowEmpty) return value;
  if (value === '' || value.split('/').some((part) => part === '' || part === '.' || part === '..' || part.startsWith('-'))) {
    throw failure('invalid_path');
  }
  return value;
}

function requirePlatformAndAuthorization(authorize) {
  if (process.platform !== 'linux') throw failure('platform_unsupported');
  if (typeof authorize !== 'function') throw failure('authorization_required');
}

function anchored(handle, name = '') {
  return `/proc/self/fd/${handle.fd}${name ? `/${name}` : ''}`;
}

async function authorizeHandle(handle, access, authorize) {
  const canonical = await fs.readlink(anchored(handle));
  if (!path.isAbsolute(canonical) || canonical.endsWith(' (deleted)')) throw failure('unsafe_path');
  try {
    await authorize(canonical, access);
  } catch (error) {
    if (error?.code === 'operation_interrupted' && error.message === 'operation_interrupted') {
      throw failure('operation_interrupted');
    }
    throw failure('authorization_required');
  }
}

async function openDirectoryAt(parent, name, flags = PATH_FLAGS) {
  return fs.open(anchored(parent, name), flags);
}

// Every ancestor is opened without following symlinks, starting at the real /.
// Subsequent operations use only pinned descriptors, including across renames.
async function openAbsoluteDirectory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw failure('invalid_path');
  const relative = value.slice(1);
  assertRelative(relative, { allowEmpty: true });
  let current = await fs.open('/', PATH_FLAGS);
  try {
    for (const part of relative ? relative.split('/') : []) {
      const next = await openDirectoryAt(current, part);
      await current.close();
      current = next;
    }
    return current;
  } catch (error) {
    await current.close();
    throw error;
  }
}

async function walkDirectory(root, relative) {
  let current = await fs.open(anchored(root), PATH_FLAGS & ~constants.O_NOFOLLOW);
  try {
    for (const part of relative ? relative.split('/') : []) {
      const next = await openDirectoryAt(current, part);
      await current.close();
      current = next;
    }
    return current;
  } catch (error) {
    await current.close();
    throw error;
  }
}

/** Bounded UTF-8 config read, with pinned ancestors and live user ACL checks. */
export async function readImportFile(root,relative,authorize){
 requirePlatformAndAuthorization(authorize);assertRelative(relative);let anchor,parent,file;
 try{
  anchor=await openAbsoluteDirectory(root);const parts=relative.split('/'),name=parts.pop();parent=await walkDirectory(anchor,parts.join('/'));
  await authorizeHandle(parent,'read',authorize);file=await fs.open(anchored(parent,name),FILE_FLAGS);
  const before=await file.stat({bigint:true});if(!before.isFile()||before.nlink!==1n)throw failure('unsafe_path');if(before.size>65536n)throw Object.assign(Error('size_limit'),{code:'size_limit',status:413});
  await authorizeHandle(file,'read',authorize);const buffer=Buffer.alloc(65537);let used=0;
  while(used<buffer.length){const {bytesRead}=await file.read(buffer,used,buffer.length-used,null);if(!bytesRead)break;used+=bytesRead;}
  if(used>65536)throw Object.assign(Error('size_limit'),{code:'size_limit',status:413});
  const after=await file.stat({bigint:true});if(BigInt(used)!==before.size||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs)throw failure('unsafe_path');await authorizeHandle(file,'read',authorize);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,used));}catch{throw Object.assign(Error('invalid_rclone_config'),{code:'invalid_rclone_config',status:400});}
 }catch(e){if(['size_limit','invalid_rclone_config'].includes(e.code))throw e;throw sanitize(e);}finally{await file?.close();await parent?.close();await anchor?.close();}
}

async function createDirectory(parent, name) {
  try {
    await fs.mkdir(anchored(parent, name), { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw failure('target_exists');
    throw error;
  }
  const handle = await openDirectoryAt(parent, name, DIRECTORY_FLAGS);
  try {
    await handle.chmod(0o700);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function checkFile(stat) {
  if (!stat.isFile() || stat.nlink !== 1) throw failure('unsafe_path');
}

async function copyFile(sourceParent, destinationParent, name, authorize, count, signal, outputName = name) {
  const source = await fs.open(anchored(sourceParent, name), FILE_FLAGS);
  let destination;
  try {
    const initial = await source.stat();
    checkFile(initial);
    await authorizeHandle(source, 'read', authorize);
    await ensureSpace(anchored(destinationParent));
    destination = await fs.open(anchored(destinationParent, outputName), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    await destination.chmod(0o600);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let remaining=0;
    while (true) {
      if(signal?.aborted)throw failure('operation_interrupted');
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      if(remaining<bytesRead){await ensureSpace(anchored(destinationParent),bytesRead);remaining=1024*1024;}
      remaining-=bytesRead;
      count.bytes += bytesRead;
      let offset = 0;
      while (offset < bytesRead) {
        const { bytesWritten } = await destination.write(buffer, offset, bytesRead - offset, null);
        if (bytesWritten === 0) throw failure('filesystem_denied');
        offset += bytesWritten;
      }
    }
    checkFile(await source.stat());
    await authorizeHandle(source, 'read', authorize);
    count.files++;
  } finally {
    if (destination) await destination.close();
    await source.close();
  }
}

async function copyDirectory(source, destination, authorize, count, signal) {
  if(signal?.aborted)throw failure('operation_interrupted');
  await authorizeHandle(source, 'read', authorize);
  await ensureSpace(anchored(destination));
  const directory = await fs.opendir(anchored(source));
  for await (const entry of directory) {
    count.entries++;
    await ensureSpace(anchored(destination));
    assertRelative(entry.name);
    // lstat selects a safe open mode; the opened descriptor is independently
    // checked, so replacing an entry between these operations cannot escape.
    const stat = await fs.lstat(anchored(source, entry.name));
    if (stat.isDirectory()) {
      const childSource = await openDirectoryAt(source, entry.name);
      let childDestination;
      try {
        childDestination = await createDirectory(destination, entry.name);
        await copyDirectory(childSource, childDestination, authorize, count, signal);
      } finally {
        if (childDestination) await childDestination.close();
        await childSource.close();
      }
    } else if (stat.isFile() && stat.nlink === 1) {
      await copyFile(source, destination, entry.name, authorize, count, signal);
    } else {
      throw failure('unsafe_path');
    }
  }
}

export async function stageFile(rootPath, relative, stagePath, authorize, {signal}={}) {
  let root, parent, stage;
  try {
    requirePlatformAndAuthorization(authorize);
    const parts = assertRelative(relative).split('/');
    const name = parts.pop();
    root = await openAbsoluteDirectory(rootPath);
    parent = await walkDirectory(root, parts.join('/'));
    await authorizeHandle(parent, 'read', authorize);
    checkFile(await fs.lstat(anchored(parent, name)));
    stage = await openAbsoluteDirectory(stagePath);
    const count = { files: 0, bytes: 0 };
    await copyFile(parent, stage, name, authorize, count, signal, 'data');
    return { sourcePath: path.join(stagePath, 'data'), ...count };
  } catch (error) {
    throw sanitize(error);
  } finally {
    for (const handle of [stage, parent, root]) if (handle) await handle.close();
  }
}

export async function stageSource(rootPath, relative, stagePath, authorize, {signal}={}) {
  let root;
  let source;
  let stage;
  let destination;
  try {
    requirePlatformAndAuthorization(authorize);
    assertRelative(relative, { allowEmpty: true });
    root = await openAbsoluteDirectory(rootPath);
    source = await walkDirectory(root, relative);
    await authorizeHandle(source, 'read', authorize);
    stage = await openAbsoluteDirectory(stagePath);
    destination = await createDirectory(stage, 'data');
    const count = { files: 0, bytes: 0, entries: 0 };
    await copyDirectory(source, destination, authorize, count, signal);
    return { sourcePath: path.join(stagePath, 'data'), files: count.files, bytes: count.bytes };
  } catch (error) {
    throw sanitize(error);
  } finally {
    for (const handle of [destination, stage, source, root]) if (handle) await handle.close();
  }
}

async function atomicPublish(publishPath, privateParent, sourceName, parent, targetName, file = false) {
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(publishPath, [...(file ? ['--file'] : []), sourceName, targetName], {
      stdio: ['ignore', 'ignore', 'ignore', 'ignore', privateParent.fd, parent.fd],
      timeout: 5000,
      killSignal: 'SIGKILL',
      env: {},
    });
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
  if (exitCode === null) throw failure('publication_uncertain');
  if (exitCode === 17) throw failure('target_exists');
  if (exitCode === 18) throw failure('cross_filesystem');
  if (exitCode === 28) throw failure('insufficient_space');
  if (exitCode !== 0) throw failure('filesystem_denied');
}

async function publisherSession(publishPath, privateParent, parent, payload, target) {
  const child = spawn(publishPath, ['--session', payload, target], {
    stdio: ['pipe', 'pipe', 'ignore', 'ignore', privateParent.fd, parent.fd], env: {},
  });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  let exited = false;
  const closed = new Promise(resolve => child.once('close', code => { exited = true; resolve(code); }));
  const protocol = createInterface({ input: child.stdout });
  const lines = protocol[Symbol.asyncIterator]();
  async function line() {
    let timer;
    try {
      const row = await Promise.race([lines.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(failure('filesystem_denied')), 5000);
      })]);
      if (row.done || row.value.length > 32) throw failure('filesystem_denied');
      return row.value;
    } finally { clearTimeout(timer); }
  }
  async function stop() {
    if (!child.stdin.writableEnded) child.stdin.end();
    let timer;
    try {
      await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
      if (!exited) { child.kill('SIGKILL'); await closed; }
    } finally { clearTimeout(timer); protocol.close(); }
  }
  async function exitCode() {
    let timer;
    try {
      return await Promise.race([closed, new Promise((_, reject) => {
        timer = setTimeout(() => reject(failure('publication_uncertain')), 5000);
      })]);
    } finally { clearTimeout(timer); }
  }
  try {
    if (await line() !== 'ready') throw failure('filesystem_denied');
    // Follow only this known child-owned descriptor, never the mutable shared
    // workspace name. The helper keeps FD6 pinned until publication/abort.
    const workspace = await fs.open(`/proc/${child.pid}/fd/6`, DIRECTORY_FLAGS & ~constants.O_NOFOLLOW);
    try {
      const stat = await workspace.stat();
      if (stat.uid !== process.geteuid() || (stat.mode & 0o7777) !== 0o700 || stat.dev !== (await parent.stat()).dev) throw failure('unsafe_path');
    } catch (error) { await workspace.close(); throw error; }
    return {
      workspace, stop,
      async publish() {
        child.stdin.end('P');
        let response;
        try { response = await line(); } catch { throw failure('publication_uncertain'); }
        const match = /^result (0|1|17|18|28)$/.exec(response);
        if (!match || await exitCode() !== Number(match[1])) throw failure('publication_uncertain');
        if (match[1] === '17') throw failure('target_exists');
        if (match[1] === '18') throw failure('cross_filesystem');
        if (match[1] === '28') throw failure('insufficient_space');
        if (match[1] !== '0') throw failure('filesystem_denied');
      },
    };
  } catch (error) {
    await stop();
    if (await closed === 20) throw failure('unsafe_path');
    if (await closed === 28) throw failure('insufficient_space');
    throw error;
  }
}

export async function publishRestore(rootPath, relative, restoredPath, authorize, {
  publishPath = fileURLToPath(new URL('./bin/db-publish', import.meta.url)),
  signal,
} = {}) {
  let root;
  let parent;
  let source;
  let destination;
  let privateParent;
  let cleanName;
  let session;
  let publicationParent;
  let published = false;
  try {
    requirePlatformAndAuthorization(authorize);
    assertRelative(relative);
    if (relative.split('/').includes('.backup-restore')) throw failure('invalid_path');
    const parts = relative.split('/');
    const name = parts.pop();
    root = await openAbsoluteDirectory(rootPath);
    parent = await walkDirectory(root, parts.join('/'));
    await authorizeHandle(parent, 'write', authorize);
    // This check is only an early rejection. Atomic RENAME_NOREPLACE below
    // remains the authority if any competing entry appears after this point.
    const existing = await fs.lstat(anchored(parent, name)).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existing) throw failure('target_exists');
    source = await openAbsoluteDirectory(restoredPath);
    await authorizeHandle(source, 'read', authorize);
    privateParent = await openAbsoluteDirectory(path.dirname(restoredPath));
    const privateStat = await privateParent.stat();
    if ((privateStat.mode & 0o077) !== 0 || privateStat.uid !== process.geteuid()) throw failure('unsafe_path');
    cleanName = `.db-publish-${randomUUID()}`;
    publicationParent = privateParent;
    if (privateStat.dev !== (await parent.stat()).dev) {
      session = await publisherSession(publishPath, privateParent, parent, cleanName, name);
      publicationParent = session.workspace;
    }
    async function preparePublication() {
      // Shared names and competing final destinations are never chmodded.
      destination = await createDirectory(publicationParent, cleanName);
      const count = { files: 0, bytes: 0, entries: 0 };
      await copyDirectory(source, destination, authorize, count, signal);
      if(signal?.aborted)throw failure('operation_interrupted');
      await authorizeHandle(parent, 'write', authorize);
      return count;
    }
    let count = await preparePublication();
    if (session) await session.publish();
    else {
      try { await atomicPublish(publishPath, privateParent, cleanName, parent, name); }
      catch (error) {
        if (error.code !== 'cross_filesystem') throw error;
        // Bind mounts may share st_dev but reject rename. EXDEV guarantees no
        // publication occurred; retry through the existing target-private
        // protocol, keeping atomic RENAME_NOREPLACE as the only final step.
        const previous = destination;
        destination = undefined;
        await previous.close();
        await fs.rm(anchored(privateParent, cleanName), { recursive: true, force: true });
        if(signal?.aborted)throw failure('operation_interrupted');
        await authorizeHandle(parent, 'write', authorize);
        session = await publisherSession(publishPath, privateParent, parent, cleanName, name);
        publicationParent = session.workspace;
        count = await preparePublication();
        await session.publish();
      }
    }
    published = true;
    return { files: count.files, bytes: count.bytes };
  } catch (error) {
    throw sanitize(error);
  } finally {
    try {
      // Reap the helper before cleanup: an unacknowledged rename must never
      // race recursive cleanup of the payload that might already be published.
      if (session) await session.stop();
      if (publicationParent && cleanName && !published) {
        // Cleanup is confined to private staging and must not mask the original
        // sanitized failure. The caller also owns this staging lifecycle.
        await fs.rm(anchored(publicationParent, cleanName), { recursive: true, force: true }).catch(() => {});
      }
    } finally {
      for (const handle of [destination, source, session?.workspace, privateParent, parent, root]) if (handle) await handle.close();
    }
  }
}

function checkNamespace(taskId,generationId) {
  for (const id of [taskId,generationId]) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/.test(id)) throw failure('invalid_path');
  }
}

/** Pin each local repository component; the CLI receives the final FD as FD4. */
export async function openLocalRepository(rootPath, relative, taskId, generationId, authorize,{create=false}={}){
 let current;
 try{
  requirePlatformAndAuthorization(authorize);assertRelative(relative,{allowEmpty:true});
  checkNamespace(taskId,generationId);
  current=await openAbsoluteDirectory(rootPath);await authorizeHandle(current,create?'write':'read',authorize);
  const base=relative.split('/').filter(Boolean),parts=[...base,'tasks',taskId,'generations',generationId];let index=0;
  for(const part of parts){
   let created=false;
   if(create){await authorizeHandle(current,'write',authorize);try{await fs.mkdir(anchored(current,part),{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;}}
   const next=await openDirectoryAt(current,part,DIRECTORY_FLAGS);await current.close();current=next;if(created)await current.chmod(0o700);if(index++>=base.length){const st=await current.stat();if(st.uid!==process.getuid()||(st.mode&0o777)!==0o700)throw failure('unsafe_path');}
  }
  await authorizeHandle(current,create?'write':'read',authorize);const handle=current;current=null;
  return {fd:handle.fd,path:await fs.readlink(anchored(handle)),close:()=>handle.close()};
 }catch(e){throw sanitize(e);}finally{await current?.close();}
}

export async function openLocalTarget(rootPath,relative,authorize){
 let root,handle;
 try{requirePlatformAndAuthorization(authorize);assertRelative(relative,{allowEmpty:true});root=await openAbsoluteDirectory(rootPath);handle=await walkDirectory(root,relative);await authorizeHandle(handle,'read',authorize);const result=handle;handle=null;return {fd:result.fd,close:()=>result.close()};}
 catch(e){throw sanitize(e);}finally{await root?.close();await handle?.close();}
}

export async function preflightRestore(rootPath,relative,authorize){
 let root,parent;
 try{requirePlatformAndAuthorization(authorize);assertRelative(relative);const parts=relative.split('/'),name=parts.pop();root=await openAbsoluteDirectory(rootPath);parent=await walkDirectory(root,parts.join('/'));await authorizeHandle(parent,'write',authorize);const found=await fs.lstat(anchored(parent,name)).catch(e=>{if(e.code!=='ENOENT')throw e;});if(found)throw failure('target_exists');return {parentPath:await fs.readlink(anchored(parent))};}
 catch(e){throw sanitize(e);}finally{await parent?.close();await root?.close();}
}

// A target-private sibling of tasks/, pinned for the entire operation. Copy
// into this directory even on EXDEV so the final rename is always local.
export async function openArtifactDirectory(rootPath, relative, taskId, generationId, authorize, {
  create = false, write = false, signal,
  publishPath = fileURLToPath(new URL('./bin/db-publish', import.meta.url)),
} = {}) {
  requirePlatformAndAuthorization(authorize);
  assertRelative(relative, {allowEmpty:true});
  checkNamespace(taskId,generationId);
  const base = relative.split('/').filter(Boolean);
  const parts = [...base, 'artifacts', taskId, generationId];
  const access = write || create ? 'write' : 'read';
  let current, expected = rootPath;
  function checkPrivate(st, directory) {
    if (st.uid !== process.geteuid() || (st.mode & 0o7777) !== (directory ? 0o700 : 0o600)) throw failure('unsafe_path');
    if (!directory) checkFile(st);
  }
  async function check(handle, canonical, mode) {
    if (signal?.aborted) throw failure('operation_interrupted');
    if (await fs.readlink(anchored(handle)) !== canonical) throw failure('unsafe_path');
    await authorizeHandle(handle, mode, authorize);
    if (await fs.readlink(anchored(handle)) !== canonical) throw failure('unsafe_path');
    if (signal?.aborted) throw failure('operation_interrupted');
  }
  try {
    current = await openAbsoluteDirectory(rootPath);
    for (const [index,part] of parts.entries()) {
      await check(current,expected,access);
      let made = false;
      if (create) {
        try { await fs.mkdir(anchored(current,part),{mode:0o700}); made = true; }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      const next = await openDirectoryAt(current,part,DIRECTORY_FLAGS);
      await current.close();
      current = next;
      expected = path.join(expected,part);
      if (made) {
        const created = await current.stat();
        if (created.uid !== process.geteuid() || (created.mode & 0o077) !== 0) throw failure('unsafe_path');
        await current.chmod(0o700);
      }
      if (index >= base.length) checkPrivate(await current.stat(),true);
    }
    await check(current,expected,access);
  } catch (error) {
    await current?.close();
    if (!create && error.code === 'ENOENT') return null;
    throw sanitize(error);
  }
  const entry = name => {
    if (assertRelative(name).includes('/')) throw failure('invalid_path');
    return anchored(current,name);
  };
  async function verify(mode) {
    if (mode === 'write' && access !== 'write') throw failure('authorization_required');
    await check(current,expected,mode);
    checkPrivate(await current.stat(),true);
  }
  function metadata(name,stat) {
    checkPrivate(stat,false);
    return {name,size:stat.size,identity:[stat.dev,stat.ino,stat.ctimeMs].join(':')};
  }
  async function confirm(info) {
    const stat = await fs.lstat(entry(info.name));
    if (metadata(info.name,stat).identity !== info.identity || stat.size !== info.size) throw failure('unsafe_path');
  }
  return {
    close: () => current.close(),
    async list() {
      try {
        await verify('read');
        const result = [];
        for (const item of await fs.readdir(anchored(current),{withFileTypes:true})) {
          if (!item.isFile() || !/^[a-zA-Z0-9_.-]+$/.test(item.name) || item.name.startsWith('-')) continue;
          const stat = await fs.lstat(entry(item.name));
          if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid() || (stat.mode & 0o7777) !== 0o600) continue;
          result.push(metadata(item.name,stat));
        }
        await verify('read');
        return result;
      } catch (error) { throw sanitize(error); }
    },
    async read(info, consume) {
      let file;
      try {
        await verify('read');
        await confirm(info);
        file = await fs.open(entry(info.name),FILE_FLAGS);
        if (metadata(info.name,await file.stat()).identity !== info.identity) throw failure('unsafe_path');
        await check(file,path.join(expected,info.name),'read');
        const result = await consume(file.createReadStream({autoClose:false}));
        await check(file,path.join(expected,info.name),'read');
        await confirm(info);
        return result;
      } catch (error) { throw sanitize(error); }
      finally { await file?.close(); }
    },
    async publishStream(makeName,input) {
      const stage='.stream-'+randomUUID()+'.partial';let output;
      try{
        await verify('write');output=await fs.open(entry(stage),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
        const hash=createHash('sha256');let size=0;
        for await(const chunk of input){
          if(signal?.aborted)throw failure('operation_interrupted');await verify('write');await ensureSpace(anchored(current),chunk.length);
          hash.update(chunk);size+=chunk.length;await output.writeFile(chunk);
        }
        await output.sync();await output.close();output=null;await verify('write');
        const name=makeName({size,digest:hash.digest('hex')});entry(name);
        await atomicPublish(publishPath,current,stage,current,name,true);return name;
      }catch(error){throw sanitize(error);}
      finally{await output?.close();await fs.unlink(entry(stage)).catch(()=>{});}
    },
    async publish(name,source) {
      const stage = '.stage-'+randomUUID()+'.partial';
      let parent;
      try {
        entry(name);
        await verify('write');
        parent = await openAbsoluteDirectory(path.dirname(source));
        checkPrivate(await parent.stat(),true);
        const sourceName = assertRelative(path.basename(source));
        checkPrivate(await fs.lstat(anchored(parent,sourceName)),false);
        await copyFile(parent,current,sourceName,async actual=>{
          if (actual !== source) throw failure('unsafe_path');
        },{files:0,bytes:0},signal,stage);
        await verify('write');
        await atomicPublish(publishPath,current,stage,current,name,true);
      } catch (error) { throw sanitize(error); }
      finally {
        await parent?.close();
        await fs.unlink(entry(stage)).catch(()=>{});
      }
    },
    async remove(info) {
      let file;
      try {
        await verify('write');
        await confirm(info);
        file = await fs.open(entry(info.name),FILE_FLAGS);
        if (metadata(info.name,await file.stat()).identity !== info.identity) throw failure('unsafe_path');
        await check(file,path.join(expected,info.name),'write');
        await verify('write');
        await confirm(info);
        await fs.unlink(entry(info.name));
      } catch (error) { throw sanitize(error); }
      finally { await file?.close(); }
    },
  };
}

/** Final target allocation. The payload is written once and renamed on-device. */
export async function createDirectOutput(rootPath,relative,authorize,ctx){
 requirePlatformAndAuthorization(authorize);assertRelative(relative);
 if(relative.split('/').includes('.backup-restore'))throw failure('invalid_path');
 let root,parent,privateParent,session,output,published=false;
 const parts=relative.split('/'),name=parts.pop(),payload='.db-direct-'+randomUUID();
 try{
  root=await openAbsoluteDirectory(rootPath);parent=await walkDirectory(root,parts.join('/'));
  const expected=path.join(rootPath,parts.join('/'));
  async function verify(){
   if(ctx.signal?.aborted)throw failure('operation_interrupted');
   if(await fs.readlink(anchored(parent))!==expected)throw failure('unsafe_path');
   await authorizeHandle(parent,'write',authorize);
  }
  await verify();const exists=await fs.lstat(anchored(parent,name)).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(exists)throw failure('target_exists');
  privateParent=await openAbsoluteDirectory(ctx.workspace);
  session=await publisherSession(fileURLToPath(new URL('./bin/db-publish',import.meta.url)),privateParent,parent,payload,name);
  output=await createDirectory(session.workspace,payload);
  return {fd:output.fd,path:'/proc/'+process.pid+'/fd/'+session.workspace.fd+'/'+payload,verify,
   async publish(){await verify();await output.chmod(0o700);await session.publish();published=true;},
   async close(){await session.stop();if(!published)await fs.rm(anchored(session.workspace,payload),{recursive:true,force:true}).catch(()=>{});
    for(const h of [output,session.workspace,privateParent,parent,root])await h.close();}
  };
 }catch(error){await session?.stop();for(const h of [output,session?.workspace,privateParent,parent,root])await h?.close();throw sanitize(error);}
}
