import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
export const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export function run(command,args=[],opts={}){
 const result=spawnSync(command,args,{cwd:root,stdio:'inherit',shell:process.platform==='win32'&&command.endsWith('.cmd'),...opts});
 if(result.error)throw result.error;if(result.status!==0)throw new Error(`${command} exited ${result.status}`);
}
export function tsc(args=[]){
 const local=path.join(root,'node_modules/typescript/bin/tsc');
 if(existsSync(local))run(process.execPath,[local,...args]);else run(process.platform==='win32'?'tsc.cmd':'tsc',args);
}
