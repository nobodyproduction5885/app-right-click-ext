import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {DatabaseSync} from 'node:sqlite';
test('all literal Store SQL statements prepare against the actual schema',()=>{
 const source=readFileSync(new URL('../crates/capture-core/src/store.rs',import.meta.url),'utf8');const d=new DatabaseSync(':memory:');d.exec(readFileSync(new URL('../crates/capture-core/sql/schema.sql',import.meta.url),'utf8'));let count=0;
 for(const match of source.matchAll(/"((?:\\.|[^"\\])*)"/g)){
  if(!/^(SELECT|INSERT|UPDATE|DELETE)\s/.test(match[1]))continue;const sql=JSON.parse('"'+match[1]+'"');assert.doesNotThrow(()=>d.prepare(sql),sql);count++;
 }
 assert(count>50,`Only ${count} statements were checked`);d.close();
});
