"""Root-only isolated Linux acceptance; creates and removes its own test accounts."""
import os,pathlib,pwd,shutil,subprocess,tempfile,http.client,socket,json,time,hashlib

assert os.getuid()==0
os.environ['PATH']=os.environ.get('PATH','')+':/usr/sbin:/sbin'
names=['duplicity-backup','db-rclone-a','db-rclone-b']
assert all(subprocess.run(['getent','passwd',n],stdout=subprocess.DEVNULL).returncode for n in names),'test accounts must not already exist'
root=pathlib.Path(tempfile.mkdtemp(prefix='db-personal-root-'));root.chmod(0o755)
created=[];application=None;node_mapping=None;running=False;env=None
def command(*args):
 r=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 assert r.returncode==0,(args,r.returncode,r.stderr.decode())
 return r
try:
 command('useradd','--system','--no-create-home','--shell','/usr/sbin/nologin',names[0]);created.append(names[0])
 for n in names[1:]:command('useradd','--create-home','--home-dir',str(root/(n+'-home')),'--shell','/bin/sh',n);created.append(n)
 app=pwd.getpwnam(names[0]);a=pwd.getpwnam(names[1]);b=pwd.getpwnam(names[2])
 binary=root/'helper';command('cc','-std=c11','-O2','-Wall','-Wextra','-Werror','native/db-personal-rclone.c','-o',str(binary));os.chown(binary,0,app.pw_gid);binary.chmod(0o4750)
 directory=pathlib.Path(a.pw_dir)/'.config/rclone';directory.mkdir(parents=True)
 for p in [directory.parent,directory]:os.chown(p,a.pw_uid,a.pw_gid);p.chmod(0o700)
 file=directory/'rclone.conf';payload=b'[fixture]\ntype=s3\nsecret_access_key=synthetic-only\n'
 def fixture():
  file.write_bytes(payload);os.chown(file,a.pw_uid,a.pw_gid);file.chmod(0o600)
 def call(op='read',uid=a.pw_uid,selector='standard',caller=names[0]):
  args=['runuser','-u',caller,'--',str(binary),op,str(uid)]+([selector] if op=='read' else [])
  return subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=6)
 fixture();original=file.stat();r=call();assert r.returncode==0,(r.returncode,r.stderr);assert r.stdout==payload
 info=json.loads(call('inspect').stdout);assert info['sources'][0]['state']==0;assert info['sources'][1]['state']==2;assert payload not in call('inspect').stdout
 assert call(uid=b.pw_uid).returncode==2
 assert call(selector='../../etc/shadow').returncode==64
 assert call(uid=0).returncode==64
 assert call(caller=names[2]).returncode!=0
 after=file.stat();assert (original.st_mode,original.st_uid,original.st_ino)==(after.st_mode,after.st_uid,after.st_ino)
 link=directory/'elsewhere';file.rename(link);file.symlink_to(link);assert call().returncode==20;file.unlink();link.rename(file)
 os.link(file,link);assert call().returncode==20;link.unlink()
 file.unlink();os.mkfifo(file,0o600);os.chown(file,a.pw_uid,a.pw_gid);assert call().returncode==20;file.unlink();fixture()
 file.write_bytes(b'x'*65537);assert call().returncode==27
 file.unlink();fixture();os.chown(file,b.pw_uid,b.pw_gid);assert call().returncode in [13,20]
 print('PASS: private 0600 read after permanent UID drop, discovery, UID isolation, fixed paths, symlink/hardlink/FIFO/owner/size rejection, unchanged source')
 # Exercise the actual root lifecycle entry, then the non-root gateway and
 # real helper through its private socket. All paths/accounts are synthetic.
 fixture();candidate=pathlib.Path('/var/apps/duplicity-backup');assert not candidate.exists();candidate.mkdir(parents=True);application=candidate
 target=application/'target';server=target/'server';(server/'bin').mkdir(parents=True);(target/'bin').mkdir()
 for p in pathlib.Path('.').glob('backup-*.mjs'):
  if not p.name.endswith('.test.mjs'):shutil.copy2(p,server/p.name)
 shutil.copytree('node_modules',server/'node_modules',symlinks=True)
 shutil.copy2('packages/duplicity-backup/app/bin/duplicity-backup-as-package',target/'bin/duplicity-backup-as-package')
 for name in ['db-cli','db-publish','db-cleanup','db-personal-rclone']:
  command('cc','-std=c11','-O2','-Wall','-Wextra','-Werror','native/'+name+'.c','-o',str(server/'bin'/name))
 worker=target/'bin/duplicity-backup-worker';worker.write_text('#!/bin/sh\nprintf "duplicity 3.2.2\\n"\n');worker.chmod(0o755)
 env=dict(os.environ,TRIM_APPNAME='duplicity-backup',TRIM_APPDEST=str(target))
 for key,name in [('TRIM_PKGVAR','var'),('TRIM_PKGETC','etc'),('TRIM_PKGHOME','home'),('TRIM_PKGTMP','tmp')]:
  p=application/name;p.mkdir();env[key]=str(p)
 runtime=pathlib.Path('/var/apps/nodejs_v22');assert not runtime.exists();runtime.mkdir();node_mapping=runtime
 (runtime/'target/bin').mkdir(parents=True);(runtime/'target/bin/node').symlink_to(shutil.which('node'))
 source=pathlib.Path('packages/duplicity-backup/cmd/main').read_text()
 for marker,path in [('DB_PREPARE_SHA',server/'backup-prepare.mjs'),('DB_WRAPPER_SHA',target/'bin/duplicity-backup-as-package'),('DB_READER_SHA',server/'bin/db-personal-rclone')]:source=source.replace('@'+marker+'@',hashlib.sha256(path.read_bytes()).hexdigest())
 main=str(root/'main');pathlib.Path(main).write_text(source)
 # fnOS extracts root-mode code as root:root 0775, unlike plain mkdir(0755).
 for p in [target,server,server/'bin',target/'bin']:p.chmod(0o775)
 def service(action):
  r=subprocess.run(['/bin/sh',main,action],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=25)
  assert r.returncode==0,(action,r.returncode,r.stderr.decode())
 def refused():
  r=subprocess.run(['/bin/sh',main,'start'],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=25);assert r.returncode!=0
 target.chmod(0o777);refused();assert target.stat().st_mode&0o777==0o777;target.chmod(0o775)
 os.chown(server,0,app.pw_gid);server.chmod(0o775);refused();assert server.stat().st_mode&0o777==0o775;os.chown(server,0,0)
 for p in [target,server,server/'bin',target/'bin']:p.chmod(0o775)
 wrapper=target/'bin/duplicity-backup-as-package';wrapper.chmod(0o777);refused();wrapper.chmod(0o644)
 original=wrapper.read_bytes();wrapper.write_bytes(original+b'\n# tampered\n');refused();wrapper.write_bytes(original)
 for p in [server/'backup-prepare.mjs',wrapper,server/'bin/db-personal-rclone']:p.chmod(0o775)
 old_wrapper=os.open(wrapper,os.O_WRONLY);old_inode=wrapper.stat().st_ino
 try:
  service('start');running=True
  assert wrapper.stat().st_ino!=old_inode
  os.write(old_wrapper,b'# stale writable descriptor\n')
  assert wrapper.read_bytes()==original
 finally:os.close(old_wrapper)
 for p in [target,server,server/'bin',target/'bin']:assert p.stat().st_mode&0o777==0o755
 pid=int((application/'var/duplicity-backup.pid').read_text());assert pathlib.Path('/proc/'+str(pid)).stat().st_uid==app.pw_uid
 sock=application/'var/service/gateway.sock';assert sock.stat().st_uid==app.pw_uid;assert sock.stat().st_mode&0o777==0o600
 assert (target/'duplicity-backup.sock').is_symlink();assert (target/'server/bin/db-personal-rclone').stat().st_mode&0o7777==0o4750
 class Connection(http.client.HTTPConnection):
  def connect(self):self.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);self.sock.settimeout(5);self.sock.connect(str(sock))
 def api(path,body=None,csrf=None):
  c=Connection('synthetic.test');headers={'X-Trim-Userid':str(a.pw_uid),'X-Trim-Isadmin':'true','Host':'synthetic.test'}
  if body is not None:headers.update({'Origin':'http://synthetic.test','X-DB-CSRF':csrf,'X-DB-Instance':status['configurationInstance'],'Content-Type':'application/json'})
  c.request('POST' if body is not None else 'GET','/app/duplicity-backup/api/'+path,body=json.dumps(body) if body is not None else None,headers=headers)
  r=c.getresponse();data=r.read();assert r.status==200,(path,r.status,data);token=r.getheader('X-DB-CSRF');c.close();return json.loads(data),token
 metadata,_=api('rclone/personal');assert metadata['sources'][0]['state']=='ready';assert b'synthetic-only' not in json.dumps(metadata).encode()
 status,csrf=api('status');preview,_=api('rclone/import/preview',{'source':{'kind':'personal','id':'standard'}},csrf);assert b'synthetic-only' not in json.dumps(preview).encode()
 api('rclone/import',{'sourceToken':preview['sourceToken'],'names':['fixture'],'expectedRevision':preview['revision']},csrf)
 saved=application/'var/workflow/rclone.conf';assert b'synthetic-only' in saved.read_bytes();assert file.read_bytes()==payload;assert file.stat().st_mode&0o777==0o600
 service('status');service('stop');running=False
 # A private root with unsupported mode is never repaired. Root ownership
 # on nonempty state must not trigger recursive chmod/chown, even on restart.
 base=application/'var'
 base.chmod(0o750);refused();assert base.stat().st_mode&0o777==0o750;base.chmod(0o700)
 outside=root/'ownership-sentinel';outside.write_bytes(b'unchanged outside');outside.chmod(0o640)
 soft=base/'unsafe-link';soft.symlink_to(outside);hard=base/'unsafe-hardlink';os.link(outside,hard)
 cached_socket=base/'synthetic.sock';listener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);listener.bind(str(cached_socket));listener.close();cached_socket.chmod(0o700)
 os.chown(base,0,0)
 def inventory():
  return {p:(st.st_ino,st.st_uid,st.st_gid,st.st_mode) for p in [base,*base.rglob('*')] for st in [p.lstat()]}
 before=inventory();previous=saved.read_bytes()
 refused()
 assert before==inventory() and saved.read_bytes()==previous
 assert outside.stat().st_uid==0 and outside.stat().st_mode&0o777==0o640 and outside.read_bytes()==b'unchanged outside'
 os.chown(base,app.pw_uid,app.pw_gid)
 service('start');running=True;assert b'synthetic-only' in saved.read_bytes()
 assert saved.stat().st_uid==app.pw_uid and saved.stat().st_mode&0o777==0o600
 assert cached_socket.stat().st_uid==0 and cached_socket.stat().st_mode&0o777==0o700
 service('stop');running=False;soft.unlink();hard.unlink();cached_socket.unlink()
 uninstall_env=dict(env,TRIM_APP_STATUS='UNINSTALL',DB_UNINSTALL_CONFIRM='delete')
 for hook in ['uninstall_init','uninstall_callback']:
  r=subprocess.run(['/bin/bash',str(pathlib.Path('packages/duplicity-backup/cmd')/hook)],env=uninstall_env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=25);assert r.returncode==0,(hook,r.returncode,r.stderr.decode())
 assert file.read_bytes()==payload
 print('PASS: actual root preparation, private socket, non-root gateway, real discovery/redacted preview/import, restart preservation and non-root confirmed uninstall')
finally:
 if running and env:subprocess.run(['/bin/sh',str(pathlib.Path('packages/duplicity-backup/cmd/main').resolve()),'stop'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 if application and application.exists():shutil.rmtree(application)
 if node_mapping and node_mapping.exists():shutil.rmtree(node_mapping)
 for name in reversed(created):subprocess.run(['userdel',*(['--remove'] if name!='duplicity-backup' else []),name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 shutil.rmtree(root)
