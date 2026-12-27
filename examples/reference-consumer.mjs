/** Explicit reference importer, NOT a Prompt Vault/Lexicon/Planner database adapter. */
import {readFileSync,mkdirSync} from 'node:fs';import {DatabaseSync} from 'node:sqlite';import {fileURLToPath} from 'node:url';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {request,profileDirectory} from './consumer-client.mjs';
export class ReferenceImporter{
 constructor(filename){mkdirSync(path.dirname(path.resolve(filename)),{recursive:true});this.db=new DatabaseSync(filename);this.db.exec("PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS imported(delivery_id TEXT PRIMARY KEY,record_id TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,capture_json TEXT NOT NULL,imported_at INTEGER NOT NULL) STRICT;");}
 persist(item){
  if(!item||typeof item.deliveryId!=='string'||!item.capture||typeof item.capture.content!=='string')throw new Error('Invalid delivery');
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const existing=this.db.prepare('SELECT record_id FROM imported WHERE delivery_id=?').get(item.deliveryId);
   if(existing){this.db.exec('COMMIT');return existing.record_id;}
   const recordId=randomUUID();this.db.prepare('INSERT INTO imported VALUES(?,?,?,?,?,?)').run(item.deliveryId,recordId,item.action,item.target,JSON.stringify(item.capture),Date.now());this.db.exec('COMMIT');return recordId;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 close(){this.db.close();}
}
async function main(){
 const argv=process.argv.slice(2);const arg=name=>{const i=argv.indexOf(name);return i>=0?argv[i+1]:undefined;};
 const credentialPath=arg('--credentials'),database=arg('--database');if(!credentialPath||!database)throw new Error('Usage: node examples/reference-consumer.mjs --credentials <consumer.json> --database <new-reference.db> [--data-dir <profile>]');
 const credential=JSON.parse(readFileSync(credentialPath,'utf8'));if(credential.role!=='consumer'||typeof credential.token!=='string'||credential.token.length!==64)throw new Error('Use a consumer-scoped credential.');
 const importer=new ReferenceImporter(database);const dir=arg('--data-dir')??profileDirectory();let count=0;
 try{
  const batch=await request(dir,credential,'claim',{limit:10});
  for(const item of batch.items){
   // A real adapter performs its domain validation here and stores record+delivery ID atomically.
   const resultRef=importer.persist(item);
   // Failure or crash here is intentional retry territory: the durable record_id is reused.
   await request(dir,credential,'ack',{deliveryId:item.deliveryId,claimToken:item.claimToken,resultRef:`reference:${resultRef}`});count++;
  }
  console.log(JSON.stringify({importedAndAcknowledged:count,paused:batch.paused,referenceOnly:true}));
 }finally{importer.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){main().catch(e=>{console.error(e.message);process.exitCode=1;});}
