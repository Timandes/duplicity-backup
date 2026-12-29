import express from 'express';
import {fileURLToPath} from 'node:url';
const app=express();
app.get('/api/status',(_req,res)=>res.json({readOnly:true,duplicity:{state:'preview'},rclone:{state:'preview'},scheduling:{available:false}}));
for(const path of ['tasks','targets','shares'])app.get('/api/'+path,(_req,res)=>res.json([]));
app.get('/api/rclone/remotes',(_req,res)=>res.json({remotes:[],revision:'',configPath:'只读预览'}));
app.use('/api',(_req,res)=>res.status(403).json({error:'read_only'}));
app.use(express.static(fileURLToPath(new URL('./dist-web',import.meta.url))));
app.listen(4173,'127.0.0.1',()=>console.log('Read-only preview: http://127.0.0.1:4173'));
