import {readFileSync,writeFileSync,existsSync,mkdirSync,renameSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {validateSnapshot,MAX_BYTES} from '../server/engine.mjs';
export {validateCollected} from '../server/collected-validation.mjs';
import {validateCollected} from '../server/collected-validation.mjs';
export function registerSnapshot(input,root=process.cwd()){
 const bytes=readFileSync(resolve(input));if(bytes.length>MAX_BYTES)throw Error('Snapshot exceeds 256 KB');
 const original=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),s=validateCollected(original);
 const web=resolve(root,'web'),lock=resolve(web,'.collection-lock');
 try{mkdirSync(lock);}catch(e){if(e.code==='EEXIST')throw Error('Collection is locked; check for another writer or interrupted run before retrying');throw e;}
 let staged=null;
 try{
  const catalog=JSON.parse(readFileSync(resolve(web,'catalog.json'),'utf8'));
  for(const entry of catalog.snapshots){
   if(typeof entry.path!=='string'||!/^\/[a-zA-Z0-9-]+\.json$/.test(entry.path))throw Error('Invalid catalog path');
   const file=resolve(web,entry.path.slice(1)),old=validateSnapshot(JSON.parse(readFileSync(file,'utf8')));
   if(old.fundSymbol===s.fundSymbol&&old.sourceId===s.sourceId&&old.asOf===s.asOf){if(!readFileSync(file).equals(bytes))throw Error('Date conflict: preserve original; investigate source correction separately');return {replayed:true,path:entry.path};}
  }
  const path='/collected-'+s.fundSymbol+'-'+s.asOf+'.json',file=resolve(web,path.slice(1));
  // A crash after the immutable file was written can leave an uncatalogued file.
  // Only exact-byte recovery is permitted; divergent content is never overwritten.
  if(existsSync(file)){if(!readFileSync(file).equals(bytes))throw Error('Uncatalogued file conflict: preserve and investigate');}
  else writeFileSync(file,bytes,{flag:'wx'});
  catalog.snapshots.push({path});staged=resolve(lock,'catalog.json');
  writeFileSync(staged,JSON.stringify(catalog,null,2)+'\n',{flag:'wx'});renameSync(staged,resolve(web,'catalog.json'));staged=null;
  return {replayed:false,path};
 }finally{if(staged)rmSync(staged,{force:true});rmSync(lock,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 if(!process.argv[2])throw Error('Usage: node scripts/register-snapshot.mjs /absolute/snapshot.json');
 console.log(JSON.stringify(registerSnapshot(process.argv[2])));
}
