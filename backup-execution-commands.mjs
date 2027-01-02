import {fail} from './backup-model.mjs';

// Render argv once for both execution and redacted previews. These functions
// describe operands only; admission and resource binding happen in callers.
export function duplicityOptions(settings){return {encryption:settings.encryption.enabled,passphrase:settings.encryption.credential,compression:settings.compression,volumeSize:settings.volumeSizeMiB,fullIfOlderThan:settings.fullIfOlderThan};}
export function duplicityArguments({operation,generation,cache,tmp,source,repository,destination,time,forceFull=false,directSource=false,allowSourceMismatch=!directSource,retention}){
 const opts=generation.options;
 const args=['--name','duplicity-backup-'+generation.id,'--archive-dir',cache,'--tempdir',tmp,'--log-fd','3','--verbosity','notice','--num-retries','1',...(!opts.encryption?['--no-encryption']:[])];
 if(operation==='backup')args.push(...(allowSourceMismatch?['--allow-source-mismatch']:[]),...(!opts.compression?['--no-compression']:[]),'--volsize',String(opts.volumeSize),'--full-if-older-than',opts.fullIfOlderThan,...(forceFull?['full']:[]),source,repository);
 else if(operation==='points')args.push('collection-status',repository);
 else if(operation.startsWith('retention-')){
  if(!retention||!['chains','age'].includes(retention.mode))fail('invalid_retention');
  if(operation==='retention-clean')args.push('--force');
  args.push(retention.mode==='chains'?'remove-all-but-n-full':'remove-older-than',String(retention.count??retention.age),repository);
 }else{
  if(!/^\d{8}T\d{6}Z$/.test(time??''))fail('invalid_restore_point');
  args.push('restore','--no-restore-ownership',...(opts.volumeSize?['--volsize',String(opts.volumeSize)]:[]),'--time',time,repository,destination);
 }
 if(generation.target.kind==='native'&&new URL(generation.target.url).protocol==='sftp:')args.unshift('--ssh-options=-oStrictHostKeyChecking=yes');
 return args;
}
export function streamFileCommand(operation,{root,stage,name,size}){
 switch(operation){
  case 'stream-capabilities':return {args:['backend','features'],operands:[root]};
  case 'list':return {args:['lsjson','--files-only','--max-depth','1'],operands:[root]};
  case 'stream-upload':return {args:['rcat'],operands:[root+'/'+stage]};
  case 'stream-publish':return {args:['rcat'],operands:[root+'/'+name]};
  case 'read':return {args:['cat','--count',typeof size==='number'?String(size+1):'$BYTE_COUNT_PLUS_ONE'],operands:[root+'/'+name]};
  case 'stream-delete':return {args:['deletefile'],operands:[root+'/'+stage]};
  default:fail('invalid_operation');
 }
}
export function rcloneFileArguments(command,config,caFile){return [...command.args,'--config',config,'--retries','1','--low-level-retries','1','--stats','0','--log-level','ERROR',...(caFile?['--ca-cert',caFile]:[]),'--',...command.operands];}
export const gzipOptions=level=>({level:level??-1});
