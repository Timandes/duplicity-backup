import {pathToFileURL} from 'node:url';

export function healthcheckUrl(env=process.env){
 let host=env.DB_LISTEN_HOST||'127.0.0.1';if(host==='0.0.0.0')host='127.0.0.1';if(host==='::')host='::1';
 const port=Number(env.DB_PORT??4173);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid healthcheck port');
 return 'http://'+(host.includes(':')&&!host.startsWith('[')?'['+host+']':host)+':'+port+'/healthz';
}
export async function checkHealth(env=process.env){
 try{const response=await fetch(healthcheckUrl(env),{signal:AbortSignal.timeout(3000),redirect:'error'});return response.ok&&(await response.json()).ready===true;}catch{return false;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=await checkHealth()?0:1;
