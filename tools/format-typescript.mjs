/** Deterministic source formatting using the already pinned TypeScript parser/printer. */
import {readdirSync,readFileSync,writeFileSync,statSync} from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {root} from './lib.mjs';
const require=createRequire(import.meta.url);
const ts=require('typescript');
const printer=ts.createPrinter({newLine:ts.NewLineKind.LineFeed});
let checked=0;
const changed=[];
function visit(dir){
 for(const name of readdirSync(dir)){
  if(['node_modules','target','release','.git','dist'].includes(name))continue;
  const file=path.join(dir,name);
  if(statSync(file).isDirectory()){visit(file);continue;}
  if(!/\.tsx?$/.test(name))continue;
  const original=readFileSync(file,'utf8');
  const source=ts.createSourceFile(file,original,ts.ScriptTarget.Latest,true,name.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  if(source.parseDiagnostics.length)throw new Error(`Refusing to format a file with parse errors: ${path.relative(root,file)}`);
  let formatted=printer.printFile(source);
  // The printer normalizes comments/blank lines on a second parse. Converge so
  // one format command is enough for freshly edited source.
  for(let pass=0;pass<6;pass++){
   const next=printer.printFile(ts.createSourceFile(file,formatted,ts.ScriptTarget.Latest,true,name.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS));
   if(next===formatted)break;
   formatted=next;
  }
  checked++;
  if(original!==formatted){changed.push(path.relative(root,file));if(!process.argv.includes('--check'))writeFileSync(file,formatted);}
 }
}
for(const folder of ['apps','packages'])visit(path.join(root,folder));
if(process.argv.includes('--check')&&changed.length){console.error(changed.map(f=>`${f}: run npm run format`).join('\n'));process.exitCode=1;}
else console.log(`TypeScript source format: ${checked} files; ${changed.length} changed.`);
