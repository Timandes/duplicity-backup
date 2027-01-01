export function layoutRemoteGraph(remotes){
 const names=[...new Set(remotes.map(r=>r.name))].sort(),present=new Set(names),edges=[];
 for(const r of [...remotes].sort((a,b)=>a.name<b.name?-1:1))for(const to of [...new Set((r.dependencies??[]).map(d=>d.name))].sort())if(present.has(to))edges.push({from:r.name,to});
 const incoming=new Map(names.map(name=>[name,0])),children=new Map(names.map(name=>[name,[]])),depth=new Map(names.map(name=>[name,0]));
 for(const {from,to} of edges){incoming.set(to,incoming.get(to)+1);children.get(from).push(to);}
 const queue=names.filter(name=>!incoming.get(name));let index=0;
 while(index<queue.length){const from=queue[index++];for(const to of children.get(from)){depth.set(to,Math.max(depth.get(to),depth.get(from)+1));incoming.set(to,incoming.get(to)-1);if(!incoming.get(to))queue.push(to);}}
 const counts=new Map(),nodes=names.map(name=>{const column=depth.get(name),row=counts.get(column)??0;counts.set(column,row+1);return {name,x:32+column*280,y:32+row*112};});
 return {nodes,edges,width:Math.max(264,...nodes.map(n=>n.x+232)),height:Math.max(176,...nodes.map(n=>n.y+112))};
}
export function filterRemoteGraph(remotes,{search='',selectedName,relatedOnly=false}={}){
 let related;
 if(relatedOnly){
  related=new Set();const nodes=new Map(remotes.map(r=>[r.name,r]));
  if(nodes.has(selectedName))for(const reverse of [false,true]){
   const todo=[selectedName],seen=new Set();while(todo.length){const name=todo.pop();if(seen.has(name))continue;seen.add(name);related.add(name);
    for(const next of reverse?remotes.filter(r=>(r.dependencies??[]).some(ref=>ref.name===name)).map(r=>r.name):(nodes.get(name)?.dependencies??[]).map(ref=>ref.name))if(nodes.has(next))todo.push(next);
   }
  }
 }
 const query=search.trim().toLowerCase();return remotes.filter(r=>(!related||related.has(r.name))&&(!query||r.name.toLowerCase().includes(query)));
}
