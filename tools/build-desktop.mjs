import {run,root} from './lib.mjs';
if(process.platform!=='win32')throw new Error('The packaged desktop build is Windows-only. Use npm run build for the extension and browser sandbox.');
run('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/Build-Windows.ps1']);
