import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveImportSelection} from './src/backup-rclone-import-selection.mjs';
const row=(name,deps=[],exists=false)=>({name,type:deps.length?'alias':'s3',importable:true,exists,dependencies:deps.map(name=>({name,path:'',field:'remote',flags:[]}))});
test('selecting a composite visibly selects its missing transitive shared dependencies',()=>{
 const preview={existingRemotes:[],remotes:[row('root',['a','b']),row('a',['leaf']),row('b',['leaf']),row('leaf')]};
 const result=resolveImportSelection(preview,['root']);assert.deepEqual(result.names,['root','a','b','leaf']);assert.deepEqual(result.requiredBy.leaf,['root']);assert.deepEqual(result.missing,[]);
 assert.deepEqual(resolveImportSelection(preview,[]).names,[]);
});
test('unselected same-name incoming nodes cannot replace existing dependency topology',()=>{
 const preview={existingRemotes:[row('leaf')],remotes:[row('root',['leaf']),row('leaf',['absent'],true)]};
 assert.deepEqual(resolveImportSelection(preview,['root']).names,['root']);assert.deepEqual(resolveImportSelection(preview,['root']).missing,[]);
 assert.deepEqual(resolveImportSelection(preview,['root','leaf']).missing,['absent']);
});
test('required selection becomes cancellable when its parent is deselected',()=>{
 const preview={existingRemotes:[],remotes:[row('root',['leaf']),row('leaf')]};
 assert.deepEqual(resolveImportSelection(preview,['root','leaf']).requiredBy.leaf,['root']);
 assert.deepEqual(Object.keys(resolveImportSelection(preview,['leaf']).requiredBy),[]);
});
test('missing unsupported and cyclic dependencies prevent confirmation without hanging',()=>{
 for(const preview of [{remotes:[row('root',['absent'])]},{remotes:[row('root',['bad']),{...row('bad'),importable:false}]},{remotes:[row('root',['loop']),row('loop',['root'])]}])assert.ok(resolveImportSelection(preview,['root']).missing.length>0);
});
test('prototype-named remotes do not acquire inherited dependency requirements',()=>{
 for(const name of ['constructor','hasOwnProperty','toString']){
  const result=resolveImportSelection({remotes:[row(name)],existingRemotes:[]},[name]);
  assert.equal(result.requiredBy[name],undefined);assert.deepEqual(result.names,[name]);
 }
});
