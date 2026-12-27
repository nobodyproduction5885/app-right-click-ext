import {fileURLToPath} from 'node:url';import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,existsSync,readdirSync} from 'node:fs';import path from 'node:path';
const root=new URL('../',import.meta.url);const text=p=>readFileSync(new URL(p,root),'utf8');const manifest=JSON.parse(text('release/edge/manifest.json'));
test('MV3 only and no broad page/clipboard/network permissions',()=>{assert.equal(manifest.manifest_version,3);assert(!manifest.host_permissions);assert(!manifest.content_scripts);assert(!manifest.permissions.includes('clipboardRead'));assert(!manifest.permissions.includes('webRequest'));assert.equal(manifest.incognito,'not_allowed');});
test('worker, popup and icon artifacts exist',()=>{for(const p of [manifest.background.service_worker,manifest.action.default_popup,...Object.values(manifest.icons)])assert(existsSync(new URL(`release/edge/${p}`,root)),p);});
test('packaged scripts have no eval or remote script imports',()=>{function scan(dir){for(const file of readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,file.name);if(file.isDirectory())scan(p);else if(file.name.endsWith('.js')){const s=readFileSync(p,'utf8');assert(!/\beval\s*\(/.test(s));assert(!/import\s*\(?\s*['"]https?:/.test(s));}}}scan(fileURLToPath(new URL('release/edge/',root)));});
test('native bridge operation list excludes generic execution',()=>{const s=text('crates/capture-tools/src/bin/capture-native-bridge.rs');assert(s.includes('"submit"'));assert(!s.includes('Command::new(req'));assert(!s.includes('powershell'));});
test('restore sanitizes staging database before live replacement',()=>{
 const s=text('crates/capture-core/src/store.rs');
 const begin=s.indexOf('pub fn restore_from');
 assert(begin>=0,'restore implementation must exist');
 const part=s.slice(begin);
 const sanitize=part.indexOf('UPDATE clients SET active=0');
 const replace=part.search(/Backup::new\(\s*&staged\s*,\s*&mut\s+self\.conn\s*\)/);
 assert(sanitize>=0,'client revocation must exist');
 assert(replace>=0,'staged-to-live replacement must exist');
 assert(sanitize<replace,'revoke staged clients before replacing the live database');
 assert(part.includes('RESTORE_RECONCILE'));
});
