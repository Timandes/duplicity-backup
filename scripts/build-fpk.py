"""Build the GUI FPK using the hash-locked duplicity runtime and official fnpack."""
import argparse,hashlib,json,shutil,subprocess,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import build_runtime
ROOT=Path(__file__).resolve().parents[1]

def verify_native(path):
 data=path.read_bytes()[:20]
 if len(data)!=20 or data[:6]!=b'\x7fELF\x02\x01' or data[18:20]!=b'\x3e\x00':raise ValueError('native helper must be Linux x86-64 ELF: '+str(path))

def production_packages(lock):
 return [name for name,info in json.loads(lock.read_text())['packages'].items() if name.startswith('node_modules/') and not info.get('dev') and not info.get('optional')]

def stage_application(runtime_stage,destination,native_bin):
 if destination.exists():raise ValueError('stage already exists: '+str(destination))
 if not (ROOT/'dist-fnos/index.html').is_file():raise ValueError('run npm run build first')
 versions=[json.loads((ROOT/name).read_text())['version'] for name in ['package.json','package-lock.json']]
 manifest=dict(line.split('=',1) for line in (ROOT/'packages/duplicity-backup/manifest').read_text().splitlines() if '=' in line)
 if versions!=[manifest['version']]*2:raise ValueError('package versions do not match')
 for name in ['db-cli','db-publish','db-cleanup','db-personal-rclone']:verify_native(native_bin/name)
 shutil.copytree(ROOT/'packages/duplicity-backup',destination)
 app=destination/'app'
 for name in ['bin','libexec','runtime','licenses','third-party','worker']:shutil.copytree(runtime_stage/'app'/name,app/name,symlinks=True,dirs_exist_ok=True)
 cli=app/'bin/duplicity-backup-cli';cli.write_text('#!/bin/sh\nset -eu\nSELF=$(readlink -f -- "$0")\nexec "$(dirname -- "$SELF")/duplicity" "$@"\n');cli.chmod(0o755)
 server=app/'server';server.mkdir()
 for source in ROOT.glob('backup-*.mjs'):
  if not source.name.endswith('.test.mjs'):shutil.copy2(source,server/source.name)
 shutil.copytree(ROOT/'dist-fnos',server/'dist-fnos')
 for name in ['package.json','package-lock.json']:shutil.copy2(ROOT/name,server/name)
 for name in production_packages(ROOT/'package-lock.json'):
  source=ROOT/name
  if not source.is_dir():raise ValueError('missing production dependency: '+name)
  shutil.copytree(source,server/name,symlinks=True,dirs_exist_ok=True,ignore=shutil.ignore_patterns('node_modules'))
 (server/'bin').mkdir()
 for name in ['db-cli','db-publish','db-cleanup','db-personal-rclone']:shutil.copy2(native_bin/name,server/'bin'/name);(server/'bin'/name).chmod(0o755)
 main=destination/'cmd/main';source=main.read_text()
 for marker,path in [('DB_PREPARE_SHA',server/'backup-prepare.mjs'),('DB_WRAPPER_SHA',app/'bin/duplicity-backup-as-package'),('DB_READER_SHA',server/'bin/db-personal-rclone')]:
  assert '@'+marker+'@' in source
  source=source.replace('@'+marker+'@',hashlib.sha256(path.read_bytes()).hexdigest())
 main.write_text(source)
 shutil.copy2(ROOT/'LICENSE',app/'licenses/Apache-2.0.txt');shutil.copy2(ROOT/'NOTICE',app/'NOTICE')
 shutil.copy2(ROOT/'licenses/runtime-builder-MIT.txt',app/'licenses/runtime-builder-MIT.txt')
 # Runtime staging copies the repository license; restore the original builder attribution.
 shutil.copy2(ROOT/'licenses/runtime-builder-MIT.txt',app/'third-party/packaging-LICENSE')
 (app/'ui/images').mkdir(parents=True,exist_ok=True)
 for name,size in [('ICON.PNG',64),('ICON_256.PNG',256)]:
  shutil.copy2(ROOT/'packages/runtime'/name,destination/name);shutil.copy2(ROOT/'packages/runtime'/name,app/'ui/images'/('icon_'+str(size)+'.png'))
 for path in (destination/'cmd').iterdir():path.chmod(0o755)
 build_runtime.validate_fnos_paths(app)
 if any(path.name=='rclone' for path in app.rglob('*')):raise ValueError('rclone must not be bundled')
 return destination

def main():
 p=argparse.ArgumentParser(description=__doc__)
 p.add_argument('--inputs',type=Path);p.add_argument('--runtime-stage',type=Path,default=ROOT/'dist/runtime-stage')
 p.add_argument('--stage',type=Path,default=ROOT/'dist/fpk-stage');p.add_argument('--native-bin',type=Path,default=ROOT/'bin')
 p.add_argument('--fnpack',type=Path);p.add_argument('--output',type=Path,default=ROOT/'dist/fpk');p.add_argument('--nosign',action='store_true');p.add_argument('--key',type=Path);p.add_argument('--cert',type=Path)
 p.add_argument('--verify',type=Path)
 args=p.parse_args()
 if args.verify:build_runtime.verify_fpk(args.verify,args.stage,signed=not args.nosign);return
 if not args.runtime_stage.exists():
  if not args.inputs:p.error('provide --inputs to assemble the locked runtime')
  build_runtime.stage(ROOT/'upstream/runtime-amd64.lock.json',args.inputs,args.runtime_stage)
 stage_application(args.runtime_stage,args.stage,args.native_bin)
 if args.fnpack:print(build_runtime.pack(args.stage,args.output,args.fnpack,nosign=args.nosign,key=args.key,cert=args.cert))
 else:print('Prepared: '+str(args.stage))
if __name__=='__main__':main()
