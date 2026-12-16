import {mkdirSync,writeFileSync,readFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseIssuer} from './parse-issuer.mjs';
import {validateCollected} from './register-snapshot.mjs';
import {ingestCaptures} from './ingest-captures.mjs';
import {SOURCES,SourceBlocked} from './latest-collectors.mjs';

export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function collectWithRetry(collect,symbol,{wait=sleep,maxAttempts=2}={}){
 for(let attempt=1;attempt<=maxAttempts;attempt++){
  try{return {capture:await collect(symbol),attempts:attempt};}
  catch(error){if(error instanceof SourceBlocked||attempt===maxAttempts)throw error;await wait(5000);}
 }
}
// A local run never pretends to be a published update. A publisher must return
// independently verified online content before the run can report success.
export async function runDaily({root,collect,publish=null,wait=sleep,now=()=>new Date()}){
 const runId='unattended-'+now().toISOString().replace(/[^0-9]/g,'')+'-'+randomUUID().slice(0,8);
 const dir=join(root,'docs/collection-runs',runId),lock=join(root,'web/.daily-run-lock');
 mkdirSync(dir,{recursive:true});
 try{mkdirSync(lock);}catch(error){if(error.code==='EEXIST')throw Error('Another daily run is active, or an interrupted run needs review');throw error;}
 const report={schemaVersion:1,runId,execution:'deterministic_program',startedAt:now().toISOString(),funds:{},publication:{status:'not_attempted'}};
 const save=()=>{writeFileSync(join(dir,'report.tmp'),JSON.stringify(report,null,2)+'\n');renameSync(join(dir,'report.tmp'),join(dir,'report.json'));};
 try{
  save();
  for(const symbol of Object.keys(SOURCES)){
   try{
    const {capture,attempts}=await collectWithRetry(collect,symbol,{wait});
    // Retain observed evidence even when parsing/registration subsequently fails.
    writeFileSync(join(dir,symbol+'.json'),JSON.stringify([capture],null,2)+'\n',{flag:'wx'});
    const snapshot=parseIssuer(capture);validateCollected(snapshot);
    if(snapshot.fundSymbol!==symbol)throw Error('Wrong fund returned');
    const [result]=ingestCaptures([capture],root);
    report.funds[symbol]={checkedAt:now().toISOString(),outcome:result.replayed?'no_new_data':'acquired',latestOfficialAsOf:result.date,attempts,
     reason:result.replayed?'完整持股與既有資料一致。':'已取得並驗證完整持股；線上更新結果另記。',path:result.path};
   }catch(error){
    report.funds[symbol]={checkedAt:now().toISOString(),outcome:'failed',reason:error instanceof SourceBlocked?'來源限制自動存取，未繞過限制。':'本次採集或資料驗證失敗，保留既有持股。',errorType:error.name};
    // Local diagnostic only; never substitute a failed source with zero holdings.
    writeFileSync(join(dir,symbol+'-error.txt'),String(error.stack??error)+'\n');
   }
   save();
  }
  const ledger=JSON.parse(readFileSync(join(root,'web/collection-checks.json'),'utf8'));
  for(const [symbol,row] of Object.entries(report.funds)){
   if(Date.parse(row.checkedAt)>=Date.parse(ledger.funds[symbol]?.checkedAt??0))ledger.funds[symbol]={...row,runId};
  }
  writeFileSync(join(root,'web/collection-checks.json.tmp'),JSON.stringify(ledger,null,2)+'\n');
  renameSync(join(root,'web/collection-checks.json.tmp'),join(root,'web/collection-checks.json'));
  report.acquisitionFinishedAt=now().toISOString();save();
  if(publish){
   report.publication={status:'running'};save();
   try{const result=await publish(report);if(!result?.verified||!result.contentId)throw Error('Publisher did not verify online content');report.publication={status:'verified',...result};}
   catch(error){report.publication={status:'failed',reason:'已保存資料，但線上更新未確認。'};writeFileSync(join(dir,'publication-error.txt'),String(error.stack??error)+'\n');}
  }else report.publication={status:'not_configured',reason:'尚未接上不依賴 AI 的發布通道。'};
  report.finishedAt=now().toISOString();save();return report;
 }finally{rmSync(lock,{recursive:true,force:true});}
}
