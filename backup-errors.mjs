export function classifyCliError(message){
 if(message.includes('filesystem_denied'))return 'filesystem_denied';
 if(message.includes('unsafe_path'))return 'unsafe_path';
 if(message.includes('authorization_required'))return 'authorization_required';
 if(message.includes('invalid_collections'))return 'invalid_collections';
 if(message.includes('snapshot_not_allowed'))return 'snapshot_not_allowed';
 if(/no space left|not enough.*space|disk quota exceeded/i.test(message))return 'insufficient_space';
 if(/permission denied|access denied/i.test(message))return 'cli_permission_denied';
 if(/certificate|host key|ssl/i.test(message))return 'cli_tls_failed';
 if(/authentication|invalid.*password|bad.*passphrase|decryption failed/i.test(message))return 'cli_auth_failed';
 return 'cli_failed';
}
export function safeDetail(code){return ['insufficient_space','cli_permission_denied','cli_tls_failed','cli_auth_failed','cli_failed'].includes(code)?code:'cli_failed';}
