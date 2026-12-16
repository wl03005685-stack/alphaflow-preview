import fs from 'node:fs';
import path from 'node:path';
import {parse,render,sourceUrl,hash} from './backup-core.mjs';
const root=path.resolve(process.argv[2]||'.'),dir=path.join(root,'state/third-party-00406A');
fs.mkdirSync(dir,{recursive:true});
const attemptPath=path.join(dir,'last-attempt.json'),now=new Date().toISOString();
const existing=fs.existsSync(attemptPath)?JSON.parse(fs.readFileSync(attemptPath)):null;
if(existing&&Date.parse(now)-Date.parse(existing.checkedAt)<6*3600000&&!process.argv.includes('--from-file')){console.log('Third-party collection skipped: six-hour minimum interval');process.exit(0);}
const lock=path.join(dir,'.lock');try{fs.mkdirSync(lock);}catch{throw Error('Third-party collector already active');}
const save=(name,value)=>{fs.writeFileSync(path.join(dir,name+'.tmp'),typeof value==='string'?value:JSON.stringify(value,null,2));fs.renameSync(path.join(dir,name+'.tmp'),path.join(dir,name));};
const id=now.replace(/[:.]/g,'-');
let evidence=null;
try{
 save('last-attempt.json',{checkedAt:now,status:'started'});
 let html;
 if(process.argv.includes('--from-file'))html=fs.readFileSync(process.argv[process.argv.indexOf('--from-file')+1],'utf8');
 else{const r=await fetch(sourceUrl,{signal:AbortSignal.timeout(25000),redirect:'error'});html=await r.text();fs.writeFileSync(path.join(dir,id+'.html'),html,{flag:'wx'});evidence={rawFile:id+'.html',sha256:hash(html),httpStatus:r.status};if(!r.ok)throw Error('HTTP '+r.status+'; no retry');}
 if(process.argv.includes('--from-file'))fs.writeFileSync(path.join(dir,id+'.html'),html,{flag:'wx'});
 evidence={...evidence,rawFile:id+'.html',sha256:hash(html)};
 const official=fs.readdirSync(path.join(root,'web')).filter(n=>/^collected-00406A-.*\.json$/.test(n)).map(n=>JSON.parse(fs.readFileSync(path.join(root,'web',n),'utf8')));
 const report=parse(html,{now,official});
 const latestPath=path.join(dir,'latest.json'),previous=fs.existsSync(latestPath)?JSON.parse(fs.readFileSync(latestPath,'utf8')):null;
 if(previous&&report.sourceDisplayedDate<previous.sourceDisplayedDate)throw Error('Source date regressed; preserve latest');
 report.rawFile=id+'.html';report.previousSourceDate=previous?.sourceDisplayedDate??null;
 report.retrievedAt=process.argv.includes('--from-file')?fs.statSync(process.argv[process.argv.indexOf('--from-file')+1]).mtime.toISOString():now;
 report.acquisitionMode=process.argv.includes('--from-file')?'previously_downloaded_public_response':'ordinary_public_http';
 fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(report,null,2),{flag:'wx'});
 save('latest.json',report);save('review.html',render(report));save('last-attempt.json',{checkedAt:now,status:'success',dateStatus:report.dateStatus,sourceDisplayedDate:report.sourceDisplayedDate,sha256:hash(html)});
 console.log(JSON.stringify({...report,holdings:report.holdings.length}));
}catch(e){
 const failure={checkedAt:now,status:'failed',error:String(e.message),errorCode:e.code??null,...evidence,officialHistoryModified:false,previousValidDataPreserved:true};
 if(e.details){failure.dateDiagnostics={...e.details};delete failure.dateDiagnostics.holdings;fs.writeFileSync(path.join(dir,id+'.rejected.json'),JSON.stringify({...failure,diagnostics:e.details},null,2),{flag:'wx'});}
 save('last-attempt.json',failure);process.exitCode=1;console.error(JSON.stringify(failure));
}finally{fs.rmdirSync(lock);}
