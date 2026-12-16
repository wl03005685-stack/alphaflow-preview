// Independent GitHub acceptance layer. Never collects from issuers or dispatches jobs.
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {archivedPublication} from './cloud-preview-verifier.mjs';
import {loadReceiptData,inspectPreview} from '../collector-runtime/collector/host-audit-evidence.mjs';
import {resolveAuditWindow,assessHostData} from '../collector-runtime/collector/host-audit-core.mjs';
import {twseSession} from '../collector-runtime/web/trading-calendar.mjs';

const REPO='wl03005685-stack/alphaflow-preview';
const FORMAL='https://alphaflow-observation-lab.wl03005685.chatgpt.site';
const FRIEND='https://wl03005685-stack.github.io/alphaflow-preview';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
export function checkWindows(now){
 return ['midnight','morning'].map(checkpoint=>{
  const w=resolveAuditWindow(now,{checkpoint});
  // The new premarket workflow is planned for 08:00; the host's older 08:05
  // acceptance task remains separate and is not rewritten by this workflow.
  const scheduledAt=checkpoint==='morning'?w.cutoffAt:w.scheduledAt;
  const scheduleDelayMs=Date.parse(w.observedAt)-Date.parse(scheduledAt);
  return {...w,scheduledAt,scheduleDelayMs,timing:scheduleDelayMs<0?'early':scheduleDelayMs>0?'late':'on_time'};
 });
}
export function selectPublication(candidates,window){
 const limit=Math.min(Date.parse(window.observedAt),Date.parse(window.cutoffAt));
 return candidates.filter(c=>c.report?.publication?.verified===true&&c.report.publication.status==='verified'&&c.report.publication.runId===c.report.runId&&Date.parse(c.report.publication.checkedAt)<limit)
  .sort((a,b)=>Date.parse(b.report.publication.checkedAt)-Date.parse(a.report.publication.checkedAt))[0]??null;
}
export function loadArchivedData(root,report,observedAt){
 const proof=report.publication;
 const archived=archivedPublication(root,proof);
 // Older artifacts omitted the journal but retained every hashed blob. Rebuild
 // only the receipt wrapper; loadReceiptData still verifies ALL original bytes.
 return loadReceiptData(root,{runId:report.runId,contentId:proof.contentId,verifiedAt:new Date(proof.completedAt??proof.checkedAt).toISOString(),capturedAt:observedAt,proof,
  verificationScope:'complete_publication_manifest',files:[...archived.files].map(([path,sha256])=>({path,sha256}))});
}
export function assessCheckpoint(candidate,window,preview){
 if(!window.cutoffReached)return {status:'pending',window,countsAsDeadlineResult:false,reason:'Deadline has not arrived'};
 if(!candidate)return {status:'unverified',window,countsAsDeadlineResult:true,reason:'No archived, verified publication before this deadline was available; this is not an issuer failure'};
 const data=loadArchivedData(candidate.root,candidate.report,window.observedAt);
 return {...assessHostData({...data,window,preview,atDeadline:true,evidenceVerified:true}),sourceGitHubRunId:candidate.id,reconstructedReceipt:true};
}
function gh(args){
 const r=spawnSync('gh',args,{encoding:'utf8',timeout:60000,maxBuffer:32*1024*1024});
 if(r.error||r.status!==0)throw Error('GitHub evidence unavailable: '+args.slice(0,2).join(' '));
 return r.stdout;
}
export async function runCheck(){
 const observedAt=new Date().toISOString(),windows=checkWindows(observedAt),out=resolve('premarket-evidence');
 fs.mkdirSync(out,{recursive:true});
 const save=(name,data)=>fs.writeFileSync(join(out,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
 const result={schemaVersion:1,observedAt,timezone:'Asia/Taipei',checkExecuted:false,issuerRequests:0,dispatchRequests:0,
  independence:'GitHub hosted runner; does not depend on the user PC',todaySession:twseSession(windows[0].localDate),errors:[],checkpoints:[]};
 try{
  const runs=JSON.parse(gh(['run','list','--repo',REPO,'--workflow','collect.yml','--limit','100','--json','databaseId,createdAt,updatedAt,status,conclusion,event,url']));
  save('collection-runs.json',runs);
  result.activeCollectionRuns=runs.filter(r=>r.status!=='completed').map(r=>({id:r.databaseId,status:r.status,url:r.url}));
  const completed=runs.filter(r=>r.status==='completed').sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
  const selected=new Map();
  for(const w of windows.filter(w=>w.cutoffReached))for(const r of completed.filter(r=>Date.parse(r.createdAt)<Date.parse(w.cutoffAt)).slice(0,3))selected.set(r.databaseId,r);
  // Current observations stay separate from both frozen deadline results.
  if(completed[0])selected.set(completed[0].databaseId,completed[0]);
  const candidates=[];
  for(const r of selected.values()){
   if(!Number.isSafeInteger(r.databaseId))continue;
   const root=join(out,'runs',String(r.databaseId));
   try{
    gh(['run','download',String(r.databaseId),'--repo',REPO,'--name','cloud-update-evidence-'+r.databaseId,'--dir',root]);
    const report=read(join(root,'state/last-run.json'));
    if(report.publication?.verified===true)candidates.push({id:r.databaseId,root,report});
   }catch(error){result.errors.push({stage:'artifact',runId:r.databaseId,reason:error.message});}
  }
  const previews=new Map();
  for(const w of windows){
   const candidate=selectPublication(candidates,w);let preview=null;
   if(w.cutoffReached&&candidate){
    const id=candidate.report.publication.contentId;
    if(!previews.has(id)){
     const requestAt=Date.parse(candidate.report.previewSync?.checkedAt);
     const run=(bin,args,options)=>{
      // Select the correct dispatch window before the shared reader's limit of
      // 12; unrelated hourly deployments cannot hide same-round evidence.
      if(args[0]==='run'&&args[1]==='list'&&Number.isFinite(requestAt))args=[...args,'--workflow','pages.yml','--created',new Date(requestAt-5000).toISOString()+'..'+new Date(requestAt+600000).toISOString()];
      return spawnSync(bin,args,options);
     };
     previews.set(id,await inspectPreview(candidate.report.publication,{root:candidate.root,now:observedAt,directory:join(out,'preview'),run}));
    }
    preview=previews.get(id);
   }
   try{result.checkpoints.push(assessCheckpoint(candidate,w,preview));}
   catch(error){result.errors.push({stage:'assessment',checkpoint:w.checkpoint,reason:error.message});result.checkpoints.push({status:'unverified',window:w,countsAsDeadlineResult:w.cutoffReached,reason:error.message});}
  }
  const urls={formal:FORMAL+'/api/collector/current',friend:FRIEND+'/sync-status.json'};
  const current={observedAt:new Date().toISOString(),countsAsDeadlineResult:false};
  for(const [name,url] of Object.entries(urls))try{
   const response=await fetch(url+'?acceptance='+Date.now(),{cache:'no-store',headers:{'Cache-Control':'no-cache'},redirect:'manual',signal:AbortSignal.timeout(30000)});
   if(!response.ok)throw Error('HTTP '+response.status);
   const data=await response.json();save('current-'+name+'.json',data);
   current[name]=name==='formal'?{contentId:data.contentId,runId:data.runId,publishedAt:data.publishedAt}:{contentId:data.sourceContentId,syncedAt:data.syncedAt};
  }catch(error){current[name]={status:'unverified',reason:error.message};}
  current.sameContent=Boolean(current.formal?.contentId&&current.formal.contentId===current.friend?.contentId);
  current.scope='Current manifest identity observation only; does not replace archived deadline data or full publication verification';
  result.currentObservation=current;
  result.checkExecuted=true;
 }catch(error){result.errors.push({stage:'infrastructure',reason:error.message});}
 save('report.json',result);
 const labels={midnight:'午夜主要目標',morning:'08:00 開盤前確認'};
 const lines=['## AlphaFlow 開盤前確認','',`實際執行：${observedAt}（UTC；台灣時間 +08:00）`,'',`驗收已執行：**${result.checkExecuted}**。採集請求：**0**。`,'', '| 截止點 | 目標資料日 | 結果 | 正式版 | 朋友版 |','|---|---|---|---|---|'];
 for(const row of result.checkpoints)lines.push(`| ${labels[row.window.checkpoint]} | ${row.window.targetAsOf??'待核對'} | ${row.status} | ${row.publication?.complete?'完成':'未證實'} | ${row.preview?.complete?'完成':'未證實'} |`);
 lines.push('','### 持股缺漏與資料日期','');
 for(const row of result.checkpoints){
  lines.push(`**${labels[row.window.checkpoint]}**`,'','| ETF | 應有日期 | 實際日期 | 來源 | 結果 |','|---|---|---|---|---|');
  for(const f of [...(row.funds??[]),...(row.overseas??[])])lines.push(`| ${f.symbol} | ${row.window.targetAsOf??'待核對'} | ${f.effectiveAsOf??f.officialAsOf??'未知'} | ${f.source??'待核對'} | ${f.complete?'完成':'待補／待核對'} |`);
  lines.push('',`其他缺失：${row.issues?.map(i=>[i.code,i.symbol].filter(Boolean).join(':')).join('、')||row.reason||'無'}`,'');
 }
 lines.push('工作成功只表示驗收程式完成；資料是否齊全以上表及 report.json 為準。延遲執行如實記錄，截止後資料不倒灌。海外來源時程另列；來源限制與證據缺失不混為一談。','',`目前兩站識別一致：${result.currentObservation?.sameContent??'未確認'}（目前觀察不代表截止前已完成）。`,'');
 const summary=lines.join('\n');fs.writeFileSync(join(out,'summary.md'),summary);
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary);
 console.log(JSON.stringify({observedAt,checkExecuted:result.checkExecuted,checkpoints:result.checkpoints.map(r=>({checkpoint:r.window.checkpoint,status:r.status,targetAsOf:r.window.targetAsOf})),errors:result.errors}));
 if(!result.checkExecuted)process.exitCode=1;
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await runCheck();
