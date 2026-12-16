import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseIssuer} from './parse-issuer.mjs';
import {registerSnapshot,validateCollected} from './register-snapshot.mjs';
export function ingestCaptures(captures,root=process.cwd()){
 const temp=mkdtempSync(join(tmpdir(),'af-capture-')),out=[];
 try{for(const capture of captures){
  const s=parseIssuer(capture);validateCollected(s);
  const catalog=JSON.parse(readFileSync(join(root,'web/catalog.json'),'utf8'));
  const old=catalog.snapshots.map(e=>({path:e.path,s:JSON.parse(readFileSync(join(root,'web',e.path.slice(1)),'utf8'))})).find(e=>e.s.fundSymbol===s.fundSymbol&&e.s.sourceId===s.sourceId&&e.s.asOf===s.asOf);
  if(old){const key=x=>JSON.stringify({fundUnits:x.fundUnits,holdings:x.holdings.map(r=>({symbol:r.symbol,shares:r.shares,weightPercent:r.weightPercent})).sort((a,b)=>a.symbol.localeCompare(b.symbol))});if(key(old.s)!==key(s))throw Error('Source correction conflict '+s.fundSymbol+' '+s.asOf);out.push({fund:s.fundSymbol,date:s.asOf,rows:s.rowCount,replayed:true,path:old.path});continue;}
  const file=join(temp,'snapshot.json');writeFileSync(file,JSON.stringify(s,null,2)+'\n');out.push({fund:s.fundSymbol,date:s.asOf,rows:s.rowCount,...registerSnapshot(file,root)});
 }return out;}finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){if(!process.argv[2])throw Error('Usage: node scripts/ingest-captures.mjs captures.json');console.log(JSON.stringify(ingestCaptures(JSON.parse(readFileSync(process.argv[2],'utf8'))),null,2));}
