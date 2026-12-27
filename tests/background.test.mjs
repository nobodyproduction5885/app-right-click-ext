/** Real worker logic with explicit Chrome and IndexedDB test doubles.
 * This is NOT installed-Edge or native focus/transport evidence. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryIndexedDB} from './idb-memory-harness.mjs';
import * as outbox from '../release/modules/apps/extension/src/outbox.js';
import {INBOX,makeCapture} from '../release/modules/packages/protocol/src/index.js';
const listeners={};
const state={storage:{},windows:[],native:[],menus:[],badges:[],titles:[],nativeHandler:null};
const extensionId='a'.repeat(32);
const url=p=>`chrome-extension://${extensionId}/${p}`;
const on=name=>({addListener:fn=>{listeners[name]=fn;}});
globalThis.chrome={
 storage:{local:{
  async get(key){if(typeof key==='string')return structuredClone({[key]:state.storage[key]});return structuredClone(state.storage);},
  async set(value){Object.assign(state.storage,structuredClone(value));},
  async remove(key){delete state.storage[key];},async setAccessLevel(){}
 }},
 runtime:{id:extensionId,getURL:url,onInstalled:on('install'),onStartup:on('startup'),onMessage:on('message'),
  async sendNativeMessage(host,request){state.native.push(structuredClone({host,request}));return state.nativeHandler?state.nativeHandler(request):Promise.reject(new Error('Native companion unavailable'));}},
 contextMenus:{onClicked:on('click'),async removeAll(){state.menus=[];},create(item){state.menus.push(structuredClone(item));}},
 windows:{async create(options){state.windows.push(structuredClone(options));return{id:1};}},
 action:{async setBadgeText(v){state.badges.push(v.text);},async setBadgeBackgroundColor(){},async setTitle(v){state.titles.push(v.title);}},
 alarms:{async get(){return{name:'retry'};},async create(){},onAlarm:on('alarm')}
};
const worker=await import('../release/modules/apps/extension/src/background.js');
function reset(settings={}){globalThis.indexedDB=new MemoryIndexedDB();Object.assign(state,{storage:{settings:{catalog:[INBOX],...settings}},windows:[],native:[],menus:[],badges:[],titles:[],nativeHandler:null});}
async function until(check){for(let i=0;i<120;i++){const result=await check();if(result)return result;await new Promise(r=>setTimeout(r,10));}throw new Error('Worker condition did not complete');}
const selection={menuItemId:'inbox',selectionText:'  exact text\n🪐  ',pageUrl:'https://example.com/article?private=query#fragment'};
const tab={id:1,title:'Source article',incognito:false};
function ui(message,sender={id:extensionId,url:url('options.html')}){return new Promise(resolve=>listeners.message(message,sender,resolve));}
function success(request,result){return{v:1,id:request.id,ok:true,result};}

test('ordinary context-menu capture saves first without opening a window or contacting native when unpaired',async()=>{
 reset();listeners.click(selection,tab);const rows=await until(async()=>{const x=await outbox.listPending();return x.length?x:null;});
 assert.equal(rows[0].capture.content,selection.selectionText);assert.equal(rows[0].capture.kind,'text');assert.deepEqual(state.windows,[]);assert.deepEqual(state.native,[]);
 assert.equal(rows[0].capture.source.pageUrl,'https://example.com/article');assert.equal(rows[0].capture.source.title,'Source article');
 await worker.drain();
});
test('link context captures the link without scraping a page',async()=>{
 reset();listeners.click({menuItemId:'inbox',linkUrl:'https://example.com/target?keep=1',pageUrl:'https://example.com/source'},tab);
 const row=await until(async()=>(await outbox.listPending())[0]);assert.equal(row.capture.kind,'link');assert.equal(row.capture.content,'https://example.com/target?keep=1');assert.equal(state.windows.length,0);await worker.drain();
});
test('linked text saves the href when Edge supplies both selectionText and linkUrl',async()=>{
 reset();listeners.click({menuItemId:'inbox',selectionText:'Learn more',linkUrl:'https://www.iana.org/domains/example?keep=1',pageUrl:'https://example.com/'},tab);
 const row=await until(async()=>(await outbox.listPending())[0]);assert.equal(row.capture.kind,'link');assert.equal(row.capture.content,'https://www.iana.org/domains/example?keep=1');assert.equal(row.capture.source.pageUrl,'https://example.com/');assert.equal(state.windows.length,0);await worker.drain();
});
test('menu exposes a selection-only silent draft action without changing Save to Inbox',async()=>{
 reset();listeners.install();
 await until(()=>state.menus.some(item=>item.id==='later') && state.menus.some(item=>item.id==='inbox') && state.titles.length>0);
 const later=state.menus.filter(item=>item.id==='later');
 assert.equal(later.length,1);
 assert.equal(later[0].title,'Save selection for later');
 assert.deepEqual(later[0].contexts,['selection']);
 assert.deepEqual(state.menus.find(item=>item.id==='inbox').contexts,['selection','link']);
 assert.deepEqual(state.windows,[]);assert.deepEqual(state.native,[]);
});
test('silent save stages exact multiline selection as text even on a hyperlink',async()=>{
 reset({token:'a'.repeat(64),clientId:'browser-a'});
 const code='  Get-ChildItem -LiteralPath ".\\α"\r\nWrite-Output "🪐 \x60 ; $var"\r\n';
 listeners.click({menuItemId:'later',selectionText:code,linkUrl:'https://example.com/href',pageUrl:'https://example.com/source?private=1'},tab);
 const draft=await until(async()=>(await outbox.listDrafts())[0]);
 assert.equal(draft.capture.kind,'text');
 assert.equal(draft.capture.content,code);
 assert.equal(draft.capture.destinationId,'inbox');
 assert.equal(draft.capture.source.pageUrl,'https://example.com/source');
 assert.equal(draft.capture.source.linkUrl,'https://example.com/href');
 assert.equal((await outbox.listPending()).length,0);
 assert.deepEqual(state.windows,[]);
 assert.deepEqual(state.native,[]);
 await until(()=>state.badges.at(-1)==='D' && state.titles.at(-1)?.includes('1 draft saved for later; none sent'));
 assert.equal(state.badges.at(-1),'D');
 assert.match(state.titles.at(-1),/1 draft saved for later; none sent/);
 await ui({action:'retry'});await worker.drain();
 assert.equal(state.native.length,0,'explicit retry cannot submit an unfinished draft');
 assert.deepEqual((await outbox.listDrafts())[0].capture,draft.capture);
});
test('silent draft refuses link-only context without selected text or native fallback',async()=>{
 reset({token:'a'.repeat(64),clientId:'browser-a'});
 listeners.click({menuItemId:'later',linkUrl:'https://example.com/script',pageUrl:'https://example.com/'},tab);
 const error=await until(()=>state.storage.lastError);
 assert.equal(error.code,'EMPTY');
 assert.equal((await outbox.listDrafts()).length,0);
 assert.equal((await outbox.listPending()).length,0);
 assert.deepEqual(state.windows,[]);assert.deepEqual(state.native,[]);
});
test('oversized silent text is refused before draft or delivery and does not lose earlier draft',async()=>{
 reset();const original=makeCapture('Retained local draft',INBOX);
 await outbox.saveDraft(original);
 listeners.click({menuItemId:'later',selectionText:'🪐'.repeat(33000),pageUrl:'https://example.com/'},tab);
 const error=await until(()=>state.storage.lastError);
 assert.equal(error.code,'INVALID');
 const drafts=await outbox.listDrafts();
 assert.equal(drafts.length,1);
 assert.deepEqual(drafts[0].capture,original);
 assert.equal((await outbox.listPending()).length,0);
 assert.deepEqual(state.windows,[]);assert.deepEqual(state.native,[]);
});

test('explicit note action persists a draft before opening its editor',async()=>{
 reset();listeners.click({...selection,menuItemId:'note'},tab);await until(()=>state.windows.length===1);assert.equal((await outbox.listDrafts()).length,1);assert.equal((await outbox.listPending()).length,0);assert(state.windows[0].url.startsWith(url('editor.html?draft=')));assert.equal(state.native.length,0);
});
test('private-window capture is rejected without reading native or saving',async()=>{
 reset();listeners.click(selection,{...tab,incognito:true});await until(()=>state.storage.lastError);assert.equal(state.storage.lastError.code,'PRIVATE');assert.equal((await outbox.listPending()).length,0);assert.equal(state.windows.length,0);
});
test('failed browser commit reports failure rather than capture success',async()=>{
 reset();globalThis.indexedDB.rejectNextWrite=true;listeners.click(selection,tab);await until(()=>state.storage.lastError);assert.equal((await outbox.listPending()).length,0);assert.equal(state.windows.length,0);assert.equal(state.native.length,0);
});
test('producer submission removes pending only for matching durable receipt',async()=>{
 reset({token:'a'.repeat(64),clientId:'browser-a'});state.nativeHandler=req=>success(req,{state:'accepted',requestId:req.args.capture.requestId,captureId:req.args.capture.captureId,acceptedAt:Date.now(),deliveryId:null});
 listeners.click(selection,tab);await until(async()=>(await outbox.listReceipts()).length===1);await worker.drain();assert.equal((await outbox.listPending()).length,0);assert.equal(state.windows.length,0);assert.equal(state.native[0].request.op,'submit');
});
test('wrong receipt cannot delete the original pending snapshot',async()=>{
 reset({token:'a'.repeat(64),clientId:'browser-a'});state.nativeHandler=req=>success(req,{state:'accepted',requestId:'wrong',captureId:'wrong',acceptedAt:Date.now(),deliveryId:null});
 listeners.click(selection,tab);const row=await until(async()=>{const x=(await outbox.listPending())[0];return x?.attempts?x:null;});await worker.drain();assert.equal(row.capture.content,selection.selectionText);assert.equal((await outbox.listReceipts()).length,0);assert.equal(state.windows.length,0);
});
test('old destination shortcut fails rather than falling back to Inbox',async()=>{
 reset();listeners.click({...selection,menuItemId:'dest:missing:1'},tab);await until(()=>state.storage.lastError);assert.equal(state.storage.lastError.code,'DESTINATION_CHANGED');assert.equal((await outbox.listPending()).length,0);
});
test('namespaced destination identity is parsed without losing its suffix',async()=>{
 const dest={...INBOX,id:'notes:research',name:'Research',revision:3};reset({catalog:[INBOX,dest]});listeners.click({...selection,menuItemId:'dest:notes:research:3'},tab);
 const row=await until(async()=>(await outbox.listPending())[0]);assert.equal(row.capture.destinationId,dest.id);assert.equal(row.capture.destinationRevision,3);await worker.drain();
});
test('mismatched content-kind is refused before being queued',async()=>{
 const dest={...INBOX,id:'links',name:'Links',accepts:['link']};reset({catalog:[INBOX,dest]});listeners.click({...selection,menuItemId:'dest:links:1'},tab);await until(()=>state.storage.lastError);assert.equal(state.storage.lastError.code,'INVALID');assert.equal((await outbox.listPending()).length,0);
});
test('untrusted page caller cannot request a native operation',async()=>{
 reset();const reply=await ui({action:'open'},{id:extensionId,url:'https://example.com/page'});assert.equal(reply.ok,false);assert.equal(state.native.length,0);assert.equal(state.windows.length,0);
});

// Interruption/race regressions: exercise registered worker handlers, not substitutes.
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};}
const paired={token:'a'.repeat(64),clientId:'browser-a'};
function accepted(req){return success(req,{state:'accepted',requestId:req.args.capture.requestId,captureId:req.args.capture.captureId,acceptedAt:Date.now(),deliveryId:null});}
async function enqueueTwo(){const a=makeCapture('first',INBOX),b=makeCapture('second',INBOX);b.capturedAt=a.capturedAt+1;await outbox.enqueue(a);await outbox.enqueue(b);return[a,b];}

test('late catalog response preserves newer pause and privacy choices',async()=>{
 reset(paired);const gate=deferred();state.nativeHandler=async req=>{await gate.promise;return success(req,[INBOX]);};
 const refresh=ui({action:'refresh'});await until(()=>state.native.length===1);
 await ui({action:'configure',paused:true,urlPolicy:'none',includeTitle:false});gate.resolve();await refresh;
 assert.equal(state.storage.settings.paused,true);assert.equal(state.storage.settings.urlPolicy,'none');assert.equal(state.storage.settings.includeTitle,false);
});
test('late catalog response cannot restore a disconnected credential',async()=>{
 reset(paired);const gate=deferred();state.nativeHandler=async req=>{await gate.promise;return success(req,[INBOX]);};
 const refresh=ui({action:'refresh'});await until(()=>state.native.length===1);await ui({action:'disconnect'});gate.resolve();await refresh;
 assert.equal(state.storage.settings.token,'');assert.equal(state.storage.settings.clientId,'');assert.equal(state.storage.settings.paused,true);
});
test('simultaneous preference edits merge instead of overwriting one another',async()=>{
 reset();await Promise.all([ui({action:'configure',paused:true}),ui({action:'configure',urlPolicy:'none'})]);
 assert.equal(state.storage.settings.paused,true);assert.equal(state.storage.settings.urlPolicy,'none');
});
test('late pairing response cannot undo disconnect',async()=>{
 reset();const gate=deferred();state.nativeHandler=async req=>{if(req.op==='pair'){await gate.promise;return success(req,{clientId:'browser-new',token:'b'.repeat(64)});}return success(req,[INBOX]);};
 const pairing=ui({action:'pair',code:'c'.repeat(64)});await until(()=>state.native.some(x=>x.request.op==='pair'));await ui({action:'disconnect'});gate.resolve();await pairing;await worker.drain();
 assert.equal(state.storage.settings.token,'');assert.equal(state.storage.settings.paused,true);
});
test('pause stops the rest of a drain without pretending to undo its in-flight request',async()=>{
 reset(paired);await enqueueTwo();const gate=deferred();state.nativeHandler=async req=>{if(req.args.capture.content==='first')await gate.promise;return accepted(req);};
 const draining=worker.drain();await until(()=>state.native.length===1);await ui({action:'configure',paused:true});gate.resolve();await draining;
 assert.equal(state.native.length,1);assert.equal((await outbox.listPending()).length,1);assert.equal((await outbox.listReceipts()).length,1);
});
test('disconnect stops the rest of a drain',async()=>{
 reset(paired);await enqueueTwo();const gate=deferred();state.nativeHandler=async req=>{if(req.args.capture.content==='first')await gate.promise;return accepted(req);};
 const draining=worker.drain();await until(()=>state.native.length===1);await ui({action:'disconnect'});gate.resolve();await draining;
 assert.equal(state.native.length,1);assert.equal((await outbox.listPending()).length,1);
});
test('discarding an unsent row removes it from an already enumerated drain',async()=>{
 reset(paired);const[,b]=await enqueueTwo();const gate=deferred();state.nativeHandler=async req=>{if(req.args.capture.content==='first')await gate.promise;return accepted(req);};
 const draining=worker.drain();await until(()=>state.native.length===1);await ui({action:'discard',id:b.requestId,kind:'pending',confirm:true});gate.resolve();await draining;
 assert.equal(state.native.length,1);assert.equal((await outbox.listPending()).length,0);
});
test('producer identity is persisted before a native send can accept the capture',async()=>{
 reset(paired);await outbox.enqueue(makeCapture('identity-bound',INBOX));let observed;
 state.nativeHandler=async req=>{observed=(await outbox.listPending())[0].producerId;return accepted(req);};await worker.drain();assert.equal(observed,'browser-a');
});
test('ambiguous handoff is not resubmitted under a new producer after re-pairing',async()=>{
 reset(paired);const c=makeCapture('possibly accepted already',INBOX);await outbox.enqueue(c);await worker.drain();
 state.storage.settings={...state.storage.settings,token:'b'.repeat(64),clientId:'browser-b'};await outbox.retryAll();state.native=[];state.nativeHandler=accepted;await worker.drain();
 assert.equal(state.native.length,0);const row=(await outbox.listPending())[0];assert.equal(row.lastError,'PRODUCER_CHANGED');assert.equal(row.blocked,true);assert.equal(row.capture.captureId,c.captureId);
});
test('same producer retries the original request after a lost reply',async()=>{
 reset(paired);const c=makeCapture('original',INBOX);await outbox.enqueue(c);await worker.drain();await outbox.retryAll();state.native=[];state.nativeHandler=accepted;await worker.drain();
 assert.equal(state.native.length,1);assert.deepEqual(state.native[0].request.args.capture,c);assert.equal((await outbox.listPending()).length,0);
});
test('draft commit refuses a target revision different from the displayed picker',async()=>{
 const old={...INBOX,id:'project',name:'Project',revision:1};reset({catalog:[INBOX,old]});const c=makeCapture('draft',old);const id=await outbox.saveDraft(c);
 state.storage.settings.catalog=[INBOX,{...old,revision:2,target:'different'}];const result=await ui({action:'commit',id,destinationId:'project',destinationRevision:1,note:''});
 assert.equal(result.ok,false);assert.equal((await outbox.listDrafts()).length,1);assert.equal((await outbox.listPending()).length,0);
});
test('draft commit requires the displayed destination revision',async()=>{
 reset();const id=await outbox.saveDraft(makeCapture('draft',INBOX));const result=await ui({action:'commit',id,destinationId:'inbox',note:''});
 assert.equal(result.ok,false);assert.equal((await outbox.listDrafts()).length,1);
});
test('matching picker revision commits without changing the original selection',async()=>{
 reset();const c=makeCapture('exact selection\n🪐',INBOX);const id=await outbox.saveDraft(c);const result=await ui({action:'commit',id,destinationId:'inbox',destinationRevision:1,note:'note'});await worker.drain();
 assert.equal(result.ok,true);assert.equal((await outbox.listPending())[0].capture.content,c.content);assert.equal((await outbox.listDrafts()).length,0);
});

test('failed durable producer binding prevents any native submission',async()=>{
 reset(paired);const c=makeCapture('binding must commit first',INBOX);await outbox.enqueue(c);globalThis.indexedDB.rejectNextWrite=true;
 state.nativeHandler=req=>accepted(req);await worker.drain();assert.equal(state.native.length,0);const row=(await outbox.listPending())[0];assert.equal(row.producerId,null);assert.equal(row.capture.content,c.content);assert.equal(row.attempts,1);
});
