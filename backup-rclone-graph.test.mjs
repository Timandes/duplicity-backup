import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutRemoteGraph,filterRemoteGraph} from './src/backup-rclone-graph-layout.mjs';
const row=(name,deps=[])=>({name,type:'alias',ready:true,dependencies:deps.map(name=>({name})),fields:{password:'NEVER-SERIALIZE'}});
const remotes=[row('root',['vault','a']),row('vault',['pool']),row('pool',['a','b']),row('a'),row('b'),row('other',['a']),row('isolate')];
test('lays out deterministic caller to dependency edges and preserves shared and isolated nodes',()=>{
 const graph=layoutRemoteGraph(remotes);assert.deepEqual(graph,layoutRemoteGraph([...remotes].reverse()));assert.equal(graph.nodes.length,7);
 assert.deepEqual(graph.edges,[{from:'other',to:'a'},{from:'pool',to:'a'},{from:'pool',to:'b'},{from:'root',to:'a'},{from:'root',to:'vault'},{from:'vault',to:'pool'}]);
 const nodes=new Map(graph.nodes.map(n=>[n.name,n]));for(const edge of graph.edges)assert.ok(nodes.get(edge.from).x<nodes.get(edge.to).x);
 assert.ok(nodes.has('isolate'));assert.equal(JSON.stringify(graph).includes('NEVER'),false);
});
test('layout safely handles empty missing and cyclic input',()=>{
 assert.equal(layoutRemoteGraph([]).nodes.length,0);
 const graph=layoutRemoteGraph([row('a',['b','missing']),row('b',['a'])]);assert.equal(graph.nodes.length,2);assert.equal(graph.edges.length,2);assert.ok(Number.isFinite(graph.width)&&Number.isFinite(graph.height));
});
test('search and selected ancestor-descendant filtering preserve safe graph metadata',()=>{
 assert.deepEqual(filterRemoteGraph(remotes,{search:'ISOL'}).map(r=>r.name),['isolate']);
 assert.deepEqual(filterRemoteGraph(remotes,{selectedName:'vault',relatedOnly:true}).map(r=>r.name),['root','vault','pool','a','b']);
 assert.deepEqual(filterRemoteGraph(remotes,{selectedName:'deleted',relatedOnly:true}),[]);
});
