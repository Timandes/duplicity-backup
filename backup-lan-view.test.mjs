import test from 'node:test';
import assert from 'node:assert/strict';
import {scanInputView} from './src/backup-lan-view.mjs';
test('active remote jobs display their accepted range while preserving the local next-scan draft',()=>{
 const draft={cidr:'192.168.1.0/24',port:'445'},job={status:'scanning',cidr:'10.2.0.0/24',port:1445};
 assert.deepEqual(scanInputView(job,draft),{cidr:'10.2.0.0/24',port:'1445'});
 assert.deepEqual(scanInputView({...job,status:'stopping'},draft),{cidr:'10.2.0.0/24',port:'1445'});
 assert.deepEqual(scanInputView({...job,status:'completed'},draft),draft);assert.deepEqual(draft,{cidr:'192.168.1.0/24',port:'445'});
});
