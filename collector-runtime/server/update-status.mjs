import {createHash} from 'node:crypto';
import {validateReviewedActions} from './reviewed-actions-validation.mjs';
export const FUNDS=['00981A','00405A','00982A','00403A','00988A','00990A'];
function actionsCoverage(assets){
 try{
  const data=validateReviewedActions(JSON.parse(assets['/domestic-actions-reviewed.json'].body));
  return {from:data.from,through:data.through,reviewedOn:data.reviewedOn,recordCount:data.records.length};
 }catch{return null;}
}
export function buildUpdateStatus(snapshots,timeline,collection,attempts,assets){
 const symbols=[...FUNDS,...(['00400A','00980A','00985A','00999A','00415A','00992A','00993A','00984A','00995A','00987A','00410A','00408A','00994A','00407A','00996A','00991A','00406A'].filter(s=>attempts.funds?.[s]||snapshots.some(x=>x.fundSymbol===s)))];
 const funds=symbols.map(fundSymbol=>{
  const saved=snapshots.filter(s=>s.fundSymbol===fundSymbol).sort((a,b)=>a.asOf.localeCompare(b.asOf));
  const latest=saved.at(-1),source=collection.sources?.[fundSymbol]??{},attempt=attempts.funds?.[fundSymbol]??null;
  const pair=timeline.funds.find(f=>f.fundSymbol===fundSymbol)?.pairs.find(p=>p.to===latest?.asOf);
  const changes=pair?pair.rows.filter(r=>r.delta!==0).length:null;
  return {fundSymbol,latestSavedAsOf:latest?.asOf??null,snapshotCount:saved.length,latestPath:latest?.path??null,
   lastCheckedAt:attempt?.checkedAt??null,lastObservedOn:source.lastObservedOn??null,
   acquisition:attempt?.outcome??'unverified',reason:attempt?.reason??'尚無逐檔檢查紀錄；下列日期來自已驗證持股。',
   latestOfficialAsOf:attempt?.latestOfficialAsOf??null,comparisonFrom:pair?.from??null,changes,
   holdingsState:!latest?'missing':!pair?'not_comparable':changes===0?'unchanged':'changed'};
 });
 const files=Object.entries(assets).filter(([path])=>path.endsWith('.json')&&path!=='/overseas-market-data.json').map(([path,a])=>({path,sha256:createHash('sha256').update(a.body).digest('hex')})).sort((a,b)=>a.path.localeCompare(b.path));
 const contentId=createHash('sha256').update(JSON.stringify({funds,files})).digest('hex');
 return {schemaVersion:1,contentId,funds,files,marketRefresh:collection.marketRefresh??null,actionsRefresh:collection.actionsRefresh??null,actionsCoverage:actionsCoverage(assets),schedule:collection.scheduleStatus,schedulerCheckedAt:collection.schedulerCheckedAt??null,lastRunAt:collection.lastRunAt??null,lastRunMode:collection.lastRunMode??null,lastScheduledRunAt:collection.lastScheduledRunAt??null,lastManualRunAt:collection.lastManualRunAt??null,
  note:'此清單是本版已驗證資料；發布完成須另由部署結果及線上內容核對。'};
}
export function assertPublished(expected,actual){
 if(expected.contentId!==actual.contentId||JSON.stringify(expected.files)!==JSON.stringify(actual.files)||JSON.stringify(expected.funds)!==JSON.stringify(actual.funds))throw Error('線上內容與待發布資料不同：已保存但尚未確認發布');
 return true;
}
