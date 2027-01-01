// Resolve explicit imports using only the server's redacted dependency metadata.
export function resolveImportSelection(preview,requestedNames){
 const incoming=new Map((preview.remotes??[]).map(r=>[r.name,r])),existing=new Map((preview.existingRemotes??[]).map(r=>[r.name,r]));
 const selected=new Set(requestedNames.filter(name=>incoming.has(name))),required=new Map(),missing=new Set();
 for(const root of [...selected]){
  const done=new Set(),active=new Set(),stack=[{name:root,exit:false}];
  while(stack.length){
   const {name,exit}=stack.pop();if(exit){active.delete(name);done.add(name);continue;}
   if(active.has(name)){missing.add(name);continue;}if(done.has(name))continue;
   let node=selected.has(name)?incoming.get(name):existing.get(name);
   if(!node){node=incoming.get(name);if(node?.importable!==false&&node)selected.add(name);}
   if(!node||node.importable===false){missing.add(name);continue;}
   active.add(name);stack.push({name,exit:true});
   for(const ref of [...(node.dependencies??[])].reverse()){
    if(ref.name!==root&&!existing.has(ref.name)&&incoming.has(ref.name)){
     if(!required.has(ref.name))required.set(ref.name,new Set());required.get(ref.name).add(root);
    }
    stack.push({name:ref.name,exit:false});
   }
  }
 }
 return {names:(preview.remotes??[]).filter(r=>selected.has(r.name)).map(r=>r.name),requiredBy:Object.assign(Object.create(null),Object.fromEntries([...required].map(([name,roots])=>[name,[...roots].sort()]))),missing:[...missing].sort()};
}
