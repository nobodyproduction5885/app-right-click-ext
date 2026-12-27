import {createServer} from 'node:http';import {readFile,stat} from 'node:fs/promises';import path from 'node:path';import {root} from './lib.mjs';
const base=path.join(root,'release/preview');const port=Number(process.env.PORT??3107);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Invalid PORT');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.json':'application/json'};
const server=createServer(async(req,res)=>{
 try{
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return;}
  const requestPath=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  let target=path.resolve(base,'.'+requestPath);if(target!==base&&!target.startsWith(base+path.sep))throw new Error('Path not allowed');
  if((await stat(target)).isDirectory())target=path.join(target,'index.html');
  const body=await readFile(target);res.writeHead(200,{'Content-Type':types[path.extname(target)]??'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self';script-src 'self';style-src 'self';img-src 'self' data:;connect-src 'none';object-src 'none';base-uri 'none';frame-ancestors 'none'"});res.end(req.method==='HEAD'?undefined:body);
 }catch{res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not found');}
});server.listen(port,'127.0.0.1',()=>console.log(`Browser sandbox: http://127.0.0.1:${port} (no native API)`));
