import {mkdirSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseIssuer} from '../scripts/parse-issuer.mjs';
import {ingestCaptures} from '../scripts/ingest-captures.mjs';
import {SourceBlocked} from '../scripts/latest-collectors.mjs';
export const CAPITAL_GAPS=[['2026/09/17','2026-09-16'],['2026/09/18','2026-09-17'],['2026/09/21','2026-09-18'],['2026/09/22','2026-09-21']];
export const FUHHWA_GAPS=Array.from({length:23},(_,i)=>'2026-09-'+String(i+1).padStart(2,'0')).filter(d=>![0,6].includes(new Date(d+'T00:00:00Z').getUTCDay())).map(d=>[d.replaceAll('-','/'),d]);
export const ALLIANZ_GAPS=FUHHWA_GAPS.map(([,d])=>{const next=new Date(d+'T00:00:00Z');do{next.setUTCDate(next.getUTCDate()+1);}while([0,6].includes(next.getUTCDay()));return [next.toISOString().slice(0,10).replaceAll('-','/'),d];});
export const runAllianzBackfill=options=>runHistoricalBackfill({...options,fundSymbol:options.fundSymbol??'00993A',sourceId:'allianz.official.fund_equity',dates:options.dates??ALLIANZ_GAPS});
export const runCapitalInnovationBackfill=options=>runHistoricalBackfill({...options,fundSymbol:'00992A',sourceId:'capital.official.fund_equity',dates:options.dates??ALLIANZ_GAPS});
export const runCapitalBackfill=options=>runHistoricalBackfill({...options,fundSymbol:'00982A',sourceId:'capital.official.fund_equity',dates:CAPITAL_GAPS});
export const runFuhhwaBackfill=options=>runHistoricalBackfill({...options,fundSymbol:'00991A',sourceId:'fuhhwa.official.fund_equity',dates:options.dates??FUHHWA_GAPS});
export const runCtbcBackfill=options=>runHistoricalBackfill({...options,fundSymbol:'00406A',sourceId:'ctbc.official.fund_equity',dates:['2026-09-29','2026-09-30','2026-10-01','2026-10-02'].map(d=>[d.replaceAll('-','/'),d])});
async function runHistoricalBackfill({root,collect,publish,fundSymbol,sourceId,dates}){
 if(!Array.isArray(dates)||!dates.length||dates.length>20||dates.some(([q,d])=>!(fundSymbol==='00406A'?/^2026-(09|10)-\d{2}$/:/^2026-09-\d{2}$/).test(d)||!(fundSymbol==='00406A'?/^2026\/(09|10)\/\d{2}$/:/^2026\/09\/\d{2}$/).test(q)||!Number.isFinite(Date.parse(q.replaceAll('/','-')))||new Date(q.replaceAll('/','-')).toISOString().slice(0,10)!==q.replaceAll('/','-')||q.replaceAll('/','-')<d||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d||d>new Date().toISOString().slice(0,10)))throw Error('Invalid bounded historical date batch');
 const runId='backfill-'+randomUUID(),dir=join(root,'docs/collection-runs',runId),lock=join(root,'web/.daily-run-lock');
 mkdirSync(dir,{recursive:true});mkdirSync(lock);
 const report={runId,startedAt:new Date().toISOString(),execution:'historical_backfill',fundSymbol,funds:{},dates:[],publication:{status:'not_attempted'}};
 const save=()=>{writeFileSync(join(dir,'report.tmp'),JSON.stringify(report,null,2));renameSync(join(dir,'report.tmp'),join(dir,'report.json'));};
 let blocked=false;
 try{
  for(const [queryDate,asOf] of dates){
   const row={queryDate,asOf};report.dates.push(row);
   const catalog=JSON.parse(readFileSync(join(root,'web/catalog.json')));
   const exists=catalog.snapshots.some(e=>{const s=JSON.parse(readFileSync(join(root,'web',e.path.slice(1))));return s.fundSymbol===fundSymbol&&s.sourceId===sourceId&&s.asOf===asOf;});
   if(exists){row.outcome='already_saved';save();continue;}
   if(blocked){row.outcome='not_attempted';row.reason='來源限制自動存取，停止後續查詢。';save();continue;}
   try{
    const capture=await collect({queryDate,asOf});
    writeFileSync(join(dir,asOf+'.json'),JSON.stringify([capture],null,2),{flag:'wx'});
    const s=parseIssuer(capture);
    if(s.fundSymbol!==fundSymbol||s.sourceId!==sourceId||s.asOf!==asOf||capture.queryDate!==queryDate)throw Error('Requested historical date did not match returned data');
    if(['00993A','00984A'].includes(fundSymbol)&&s.observation.pcfApplicableDate!==queryDate.replaceAll('/','-'))throw Error('PCF applicability date mismatch');
    const [result]=ingestCaptures([capture],root);
    row.outcome=result.replayed?'already_saved':'acquired';row.rowCount=result.rows;row.path=result.path;
   }catch(error){row.outcome='failed';row.reason=error instanceof SourceBlocked?'來源限制自動存取，未繞過限制。':'指定日期查詢或完整性驗證失敗，未匯入。';blocked=error instanceof SourceBlocked;writeFileSync(join(dir,asOf+'-error.txt'),String(error.stack??error));}
   row.checkedAt=new Date().toISOString();save();
  }
  // Publish even on a duplicate replay: a prior attempt may have saved locally but failed online.
  if(report.dates.some(r=>['acquired','already_saved'].includes(r.outcome))){
   try{const proof=await publish(report);if(!proof?.verified)throw Error('Publication not verified');report.publication={status:'verified',...proof};}
   catch(error){report.publication={status:'failed'};writeFileSync(join(dir,'publication-error.txt'),String(error.stack??error));}
  }
  report.finishedAt=new Date().toISOString();save();
  report.exitCode=report.publication.status!=='verified'?2:report.dates.some(r=>!['acquired','already_saved'].includes(r.outcome))?1:0;
  save();return report;
 }finally{rmSync(lock,{recursive:true,force:true});}
}
