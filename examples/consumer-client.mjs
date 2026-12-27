/** Node 22+ reference client. No HTTP listener, shell execution, or database sharing. */
import net from 'node:net';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
export const MAX_FRAME=256*1024;
export function profileDirectory(){return process.platform==='win32'?path.join(process.env.LOCALAPPDATA??'', 'NobodyWorld','Capture'):path.join(process.env.XDG_DATA_HOME??path.join(os.homedir(),'.local/share'),'nobodyworld-capture');}
export function endpoint(dir){return process.platform==='win32'?`\\\\.\\pipe\\nobodyworld-capture-${createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0,24)}`:path.join(dir,'broker.sock');}
export function request(dir,credential,op,args={}){
 return new Promise((resolve,reject)=>{
  const id=randomUUID();const body=Buffer.from(JSON.stringify({v:1,id,op,args,token:credential.token}));
  if(body.length>MAX_FRAME){reject(new Error('FRAME_LIMIT'));return;}
  const header=Buffer.alloc(4);header.writeUInt32LE(body.length);const socket=net.createConnection(endpoint(dir));let data=Buffer.alloc(0);let expected=null;let settled=false;
  const fail=error=>{if(!settled){settled=true;socket.destroy();reject(error);}};
  socket.setTimeout(10000,()=>fail(new Error('TIMEOUT: retry only an idempotent operation')));
  socket.once('connect',()=>socket.write(Buffer.concat([header,body])));socket.once('error',fail);
  socket.on('data',chunk=>{if(data.length+chunk.length>MAX_FRAME+4){fail(new Error('FRAME_LIMIT'));return;}data=Buffer.concat([data,chunk]);
   if(expected===null&&data.length>=4){expected=data.readUInt32LE(0);if(expected<1||expected>MAX_FRAME){fail(new Error('FRAME_LIMIT'));return;}}
   if(expected!==null&&data.length>=expected+4){try{if(data.length!==expected+4)throw new Error('Unexpected trailing data');const response=JSON.parse(data.subarray(4).toString('utf8'));if(response.v!==1||response.id!==id)throw new Error('Invalid correlated response');if(!response.ok)throw new Error(`${response.error?.code??'ERROR'}: ${response.error?.message??'Request failed'}`);settled=true;socket.end();resolve(response.result);}catch(e){fail(e);}}
  });socket.once('end',()=>{if(!settled)fail(new Error('Truncated companion response'));});
 });
}
