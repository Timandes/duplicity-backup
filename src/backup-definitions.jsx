import React,{useState} from 'react';
import {expand,fail,pipeline} from '../backup-entity-validation.mjs';
import {Empty,ErrorBox,RequiredMark} from './backup-ui.jsx';
import {isOpenWrt,openWrtNames} from '../backup-openwrt-model.mjs';
import {OpenWrtFields,readOpenWrtConnection} from './backup-openwrt.jsx';

const sourceTypes={directory:'共享目录',file:'共享文件',...openWrtNames,'self-config':'应用配置','duplicity-point':'Duplicity 恢复点'};
const processorTypes={duplicity:'Duplicity',nop:'NOP · 直接传递',archive:'JSON 归档',compression:'gzip 压缩',encryption:'AES-256-GCM 加密',chain:'处理链','configuration-validation':'配置校验'};
const directions={archive:{pack:'打包',unpack:'解包'},compression:{compress:'压缩',decompress:'解压'},encryption:{encrypt:'加密',decrypt:'解密'}};
const kinds={files:'文件树',blob:'单个文件','repository-plan':'Duplicity 仓库','validated-config':'已验证配置'};
export function recipe(processor,processors){
 const tree=expand(processor,node=>processors.find(p=>p.id===node.processorId)??fail('processor_not_found'));
 const {input,output,steps}=pipeline(tree);
 return {tree,steps,input,output,label:input?kinds[input]+' → '+kinds[output]:'保持输入不变'};
}
export function describe(item,data){
 if(!item)return '不可用';
 const {ext,type}=item,location=ext.input??ext;
 if(isOpenWrt(type))return 'root@'+ext.connection.host+':'+ext.connection.port;
 if(type==='configuration-validation')return '仅用于配置导入';
 if(type==='self-config')return '完整接管 · 含私有凭据';
 if(type==='duplicity-point')return (data.tasks.find(t=>t.id===ext.sourceTaskId)?.name??'历史任务')+' · '+ext.point;
 if(type==='directory'||type==='file')return [data.shares.find(s=>s.id===location.shareId)?.label??location.shareId,location.path].filter(Boolean).join(' / ');
 if(type==='duplicity')return [ext.mode==='full-only'?'仅全量':ext.fullIfOlderThan+' 全量周期，其间增量',ext.volumeSizeMiB+' MiB',ext.compression?'压缩':'不压缩',ext.encryption.enabled?'GPG 加密':'不加密'].join(' · ');
 if(type==='chain')return ext.nodes.map(n=>data.processors.find(p=>p.id===n.processorId)?.name??'不可用').join(' → ');
 return directions[type]?.[ext.direction]??'保持输入不变';
}
export function DefinitionWorkspace({collection,data,selectedId,disabled,onSelect,onTask,onTest,open}){
 const isSource=collection==='sources',label=isSource?'来源':'处理器',types=isSource?sourceTypes:processorTypes;
 const items=data[collection],item=items.find(i=>i.id===selectedId)??items[0];
 const refs=data.tasks.filter(t=>isSource?t.ext.sources.some(s=>s.sourceId===item?.id):t.processorId===item?.id);
 const chains=isSource?[]:data.processors.filter(p=>p.ext.nodes?.some(n=>n.processorId===item?.id));
 return <>
  <div className="toolbar"><button aria-label={'新建'+label} className="primary" disabled={disabled} onClick={()=>open(collection+'-new',{collection})}>＋ 新建{label}</button><span className="count">{items.length} 个{label}</span></div>
  {!item?<Empty title={'创建第一个'+label} text={isSource?'选择共享目录、单个文件或完整应用配置。恢复点来源在创建恢复任务时生成。':'保存可重复使用的处理器，也可以把多个处理器按顺序组合成处理链。'}/>:<>
   <section className="card"><table className="table" aria-label={label+'列表'}><thead><tr><th>{label} / 类型</th><th>{isSource?'位置或范围':'处理方式'}</th><th>{isSource?'提供内容':'输入与输出'}</th></tr></thead>
    <tbody>{items.map(row=><tr key={row.id} className={'selectable-row '+(item.id===row.id?'selected':'')} aria-selected={item.id===row.id} aria-disabled={!!disabled} onClick={()=>{if(!disabled)onSelect(row.id);}}>
     <td><button className="task-link" disabled={disabled} onClick={e=>{e.stopPropagation();onSelect(row.id);}}>{row.name}</button><small>{types[row.type]}</small></td>
     <td>{describe(row,data)}</td><td>{isSource?(row.type==='self-config'?'配置快照':row.type==='file'?'单个文件':'文件树'):recipe(row,items).label}</td>
    </tr>)}</tbody>
   </table></section>
   <section className="card"><div className="section-head"><h3>{item.name}</h3><div className="actions">
    {isSource&&isOpenWrt(item.type)&&<button className="small" disabled={disabled} onClick={()=>onTest(item)}>测试连接</button>}
    <button className="small" disabled={disabled} onClick={()=>open(collection+'-edit',{collection,item})}>编辑{label}</button>
    <button className="small danger" disabled={disabled} onClick={()=>open('definition-delete',{collection,item})}>删除{label}</button>
   </div></div>
   <div className="detail"><dl className="kv"><dt>{label}类型</dt><dd>{types[item.type]}</dd><dt>{isSource?'来源内容':'处理方式'}</dt><dd>{describe(item,data)}</dd>
    {item.type==='duplicity-point'&&<><dt>仓库代次</dt><dd>{item.ext.generationId}</dd></>}
    {(item.ext.credentialConfigured||item.ext.encryption?.credentialConfigured)&&<><dt>加密口令</dt><dd>已配置，密钥不会回显</dd></>}
    {!!chains.length&&<><dt>引用处理链</dt><dd>{chains.map(c=>c.name).join('、')}</dd></>}
   </dl><h3>直接关联任务 {refs.length}</h3>{refs.map(t=><div className="activity" key={t.id}><button className="link" disabled={disabled} onClick={()=>onTask(t.id)}>{t.name}</button></div>)}</div></section>
  </>}
 </>;
}

export function OrderedRow({index,rows,label,onChange,children}){
 function move(offset){
  const next=rows.slice(),[row]=next.splice(index,1);
  next.splice(index+offset,0,row);onChange(next);
 }
 return <div className="ordered-row">{children}
  <div className="actions">{[['上移',-1],['下移',1],['移除',0]].map(([name,offset])=><button type="button" className="link" key={name} aria-label={name+label+' '+(index+1)}
   disabled={offset===0?rows.length===1:!rows[index+offset]} onClick={()=>offset?move(offset):onChange(rows.filter((_,i)=>i!==index))}>{name}</button>)}</div>
 </div>;
}
export function CredentialFields({configured}){
 const [secret,setSecret]=useState('');
 return <>
  <label>加密口令{!configured&&<RequiredMark/>}<input aria-label="加密口令" name="credential" type="password" autoComplete="new-password" maxLength="4096" required={!configured} value={secret} onChange={e=>setSecret(e.target.value)} placeholder={configured?'留空保留已保存口令':''}/></label>
  {(!configured||secret)&&<label>确认口令<RequiredMark/><input aria-label="确认口令" type="password" autoComplete="new-password" required maxLength="4096" ref={input=>input?.setCustomValidity(input.value===secret?'':'两次口令不一致')} onChange={e=>e.target.setCustomValidity(e.target.value===secret?'':'两次口令不一致')}/></label>}
 </>;
}
function sourceExt(type,fields,old){
 if(isOpenWrt(type))return {connection:readOpenWrtConnection(fields)};
 if(type==='duplicity-point')return old;
 if(type==='self-config')return {scope:'complete-takeover'};
 const location={shareId:fields.shareId,path:fields.path};
 return type==='file'?{input:{kind:'shared-file',...location}}:location;
}
function processorExt(type,fields,nodes){
 const {direction,credential,mode,fullIfOlderThan,volumeSizeMiB,level}=fields;
 const secret=credential?{credential}:{};
 switch(type){
  case 'duplicity':return {mode,fullIfOlderThan:fullIfOlderThan??'1W',volumeSizeMiB:Number(volumeSizeMiB),compression:!!fields.compression,encryption:fields.encryption?{enabled:true,...secret}:{enabled:false}};
  case 'configuration-validation':return {purpose:'import'};
  case 'archive':return {direction,format:'json'};
  case 'compression':return {direction,algorithm:'gzip',...(level?{level:Number(level)}:{})};
  case 'encryption':return {direction,format:'aes-256-gcm',...secret};
  case 'chain':return {nodes};
  default:return {};
 }
}
function ProcessorInputs({type,ext,processors,item,nodes,setNodes}){
 const [mode,setMode]=useState(ext.mode??'full-and-incremental'),[encrypted,setEncrypted]=useState(!!ext.encryption?.enabled);
 const [direction,setDirection]=useState(ext.direction??Object.keys(directions[type]??{})[0]);
 if(type==='duplicity')return <>
  <label>备份方式<select aria-label="备份方式" name="mode" value={mode} onChange={e=>setMode(e.target.value)}><option value="full-only">仅全量</option><option value="full-and-incremental">全量与增量</option></select></label>
  {mode==='full-and-incremental'&&<label>全量周期<select aria-label="全量周期" name="fullIfOlderThan" defaultValue={ext.fullIfOlderThan??'1W'}>{[...new Set(['1D','1W','2W','1M','3M','1Y',ext.fullIfOlderThan].filter(Boolean))].map(v=><option key={v}>{v}</option>)}</select></label>}
  <label>卷大小（MiB）<RequiredMark/><input name="volumeSizeMiB" aria-label="卷大小" type="number" min="1" max="1024" required defaultValue={ext.volumeSizeMiB??200}/></label>
  <label className="check"><input type="checkbox" name="compression" defaultChecked={ext.compression??true}/>压缩备份数据</label>
  <label className="check"><input type="checkbox" name="encryption" checked={encrypted} onChange={e=>setEncrypted(e.target.checked)}/>GPG 口令加密</label>
  {encrypted&&<CredentialFields configured={ext.encryption?.credentialConfigured}/>}
 </>;
 if(type==='chain')return <>
  <p className="caption">依次执行节点。可重复引用同一处理器或其他处理链。</p>
  {nodes.map((node,i)=><OrderedRow key={node.nodeId} index={i} rows={nodes} label="节点" onChange={setNodes}>
   <label>节点 {i+1}<RequiredMark/><select aria-label={'节点 '+(i+1)} required value={node.processorId} onChange={e=>setNodes(nodes.map(n=>n===node?{...node,processorId:e.target.value}:n))}>
    <option value="">选择处理器</option>{processors.filter(p=>p.id!==item?.id).map(p=><option key={p.id} value={p.id}>{p.name} · {recipe(p,processors).label}</option>)}
   </select></label>
  </OrderedRow>)}
  <button type="button" disabled={nodes.length>=63} onClick={()=>{
   let i=1;while(nodes.some(n=>n.nodeId==='node-'+i))i++;
   setNodes([...nodes,{nodeId:'node-'+i,processorId:''}]);
  }}>添加节点</button>
 </>;
 if(type==='configuration-validation')return <p>仅用于配置导入。</p>;
 if(type==='nop')return <p className="caption">不转换内容。可将文件树直接写入新目录。</p>;
 return <>
  <label>操作<select name="direction" value={direction} onChange={e=>setDirection(e.target.value)}>{Object.entries(directions[type]).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
  {direction==='compress'&&<label>压缩级别<input name="level" type="number" min="0" max="9" placeholder="0–9，留空使用默认值" defaultValue={ext.level}/></label>}
  {type==='encryption'&&<CredentialFields configured={ext.credentialConfigured}/>}
 </>;
}
export function DefinitionForm({collection,item,data,onDirty,onSave,onCancel,busy}){
 const isSource=collection==='sources',label=isSource?'来源':'处理器';
 const [type,setType]=useState(item?.type??(isSource?'directory':'duplicity'));
 const [nodes,setNodes]=useState(item?.ext.nodes??[{nodeId:'node-1',processorId:''}]);
 const ext=item?.type===type?item.ext:{},location=ext.input??ext,readable=data.shares.filter(s=>s.readable);
 let error='',description='';
 if(type==='chain'&&nodes.every(n=>n.processorId)){
  try{description=recipe({type,id:item?.id,ext:{nodes}},data.processors).label;}
  catch(e){error=e.code??'invalid_processor';}
 }
 function submit(event){
  event.preventDefault();if(error)return;
  const fields=Object.fromEntries(new FormData(event.currentTarget));
  const value=isSource?sourceExt(type,fields,ext):processorExt(type,fields,nodes);
  onSave({name:fields.name,type,ext:{schemaVersion:1,...value},...(item?{expectedRevision:item.revision}:{})});
 }
 return <form onSubmit={submit} autoComplete="off" onChange={onDirty}><fieldset disabled={busy}>
  <label>{label}名称<input name="name" aria-label={label+'名称'} placeholder={isSource?'留空根据来源自动命名':'留空根据处理方式自动命名'} maxLength="260" defaultValue={item?.name}/></label>
  <label>{label}类型<select aria-label={label+'类型'} disabled={!!item} value={type} onChange={e=>setType(e.target.value)}>
   {Object.entries(isSource?sourceTypes:processorTypes).filter(([id])=>!['duplicity-point','configuration-validation'].includes(id)||type===id).map(([id,text])=><option key={id} value={id}>{text}</option>)}
  </select></label>
  {isSource?(isOpenWrt(type)?<OpenWrtFields key={type} type={type} connection={ext.connection}/>:type==='self-config'?<p className="note warning">完整接管包含任务、历史代次、私有凭据和 Remote 配置。必须加密导出。</p>:type==='duplicity-point'?<p>{describe(item,data)}</p>:<>
   <label>来源共享<RequiredMark/><select aria-label="来源共享" name="shareId" required defaultValue={location.shareId??(readable.length===1?readable[0].id:'')}><option value="">选择已授权可读共享</option>{readable.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
   <label>共享内相对路径{type==='file'&&<RequiredMark/>}<input aria-label="共享内相对路径" name="path" required={type==='file'} maxLength="1024" defaultValue={location.path} placeholder={type==='file'?'例如 Documents/list.txt':'留空为共享根目录'}/></label>
  </>):<ProcessorInputs key={type} {...{type,ext,processors:data.processors,item,nodes}} setNodes={rows=>{onDirty();setNodes(rows);}}/>}
  {item&&<p className="note">保存会影响所有引用此{label}的任务。内容改变后将建立新代次。</p>}
  {description&&<p className="caption">{description}</p>}<ErrorBox code={error}/>
  <div className="panel-footer"><button type="button" onClick={onCancel}>取消</button><button className="primary" disabled={!!error}>保存{label}</button></div>
 </fieldset></form>;
}
