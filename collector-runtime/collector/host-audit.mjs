// Fixed host audit: ordinary HTTP, hash verification, and bounded recovery.
// This entry point never invokes an AI model or a conversation automation.
import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {resolveAuditWindow,assessHostData} from './host-audit-core.mjs';
import {captureHostEvidence,loadReceiptData,inspectPreview} from './host-audit-evidence.mjs';
import {planHostRecovery} from './host-recovery.mjs';
import {dispatchPreview} from './preview-sync.mjs';

const json=file=>JSON.parse(readFileSync(file,'utf8'));
const optional=file=>{try{return json(file);}catch{return null;}};
const write=(file,value)=>{mkdirSync(resolve(file,'..'),{recursive:true});writeFileSync(file+'.tmp',typeof value==='string'?value:JSON.stringify(value,null,2));renameSync(file+'.tmp',file);};
const iso=()=>new Date().toISOString();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const htmlEscape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const taipei=value=>value?new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'尚未確認';
const statusText={complete:'已完成',incomplete:'尚未補齊',unverified:'證據不足，待確認',pending:'尚未到截止點'};

export function renderAuditReport(report){
 const a=report.current??{},deadlines=report.deadlines??[];
 const globalState={target_available:'已取得目標日',pending_source_update:'已查來源，日期尚未更新',freshness_unverified:'需重新查核來源',missing_holdings:'缺少完整持股'};
 const globalCheck={checked_unchanged:'已檢查，內容未變',checked_acquired:'已取得來源',not_checked:'未完成檢查',failed:'來源檢查失敗',stale_check:'上次檢查過久',checked_after_cutoff:'截止後才檢查',newer_source_not_published:'較新來源尚未發布'};
 return `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AlphaFlow 主機驗收</title><style>body{font:17px/1.65 system-ui,sans-serif;background:#f3f6fa;color:#15243b;max-width:1100px;margin:30px auto;padding:0 20px}section{background:white;padding:24px;border-radius:14px;margin:18px 0}h1,h2{line-height:1.3}table{border-collapse:collapse;width:100%;text-align:left}td,th{padding:10px;border-bottom:1px solid #dce3ee}.note{color:#52647a}.tag{font-weight:bold;color:${a.status==='complete'?'#176447':'#9a430a'}}code{overflow-wrap:anywhere}li{margin:8px 0}</style><h1>AlphaFlow 主機驗收</h1><p>檢查時間：${htmlEscape(taipei(report.finishedAt??report.startedAt))}（台灣時間）<br>目標資料日：${htmlEscape(report.window?.targetAsOf)} · 固定程式執行，不使用 AI 模型</p>
 <section><h2>目前資料：<span class="tag">${statusText[a.status]??'執行未完成'}</span></h2><p>主清單台股 ETF：${(a.funds??[]).filter(f=>f.complete).length}／${(a.funds??[]).length} 檔。規模依官方基金淨資產判定，門檻 100 億元。</p><table><tr><th>ETF</th><th>官方資料日</th><th>目前顯示資料日</th><th>來源</th></tr>${(a.funds??[]).map(f=>`<tr><td>${htmlEscape(f.symbol)}</td><td>${htmlEscape(f.officialAsOf??'未知')}</td><td>${htmlEscape(f.effectiveAsOf??'未補齊')}</td><td>${f.source==='third_party'?'第三方 · 日期暫定':f.source==='official'?'官方':'待補齊'}</td></tr>`).join('')}</table><p class="note">00406A 第三方日期依使用者授權暫按顯示日減一天；不混入官方歷史、成本及回測。未知基金資產及單位數保留未知。</p></section>
 <section><h2>全球主動 ETF：${statusText[a.globalCompletionStatus]??'待查核'}</h2><table><tr><th>ETF</th><th>完整持股日／檔數</th><th>資料狀態</th><th>來源最後檢查（台灣）</th></tr>${(a.overseas??[]).map(f=>`<tr><td>${htmlEscape(f.symbol)}</td><td>${htmlEscape(f.effectiveAsOf??'未知')}／${htmlEscape(f.rowCount??'未知')} 檔</td><td>${f.requiredForCompletion?htmlEscape(globalState[f.dataStatus]??f.reason??'待確認'):'規模未達門檻'}</td><td>${htmlEscape(taipei(f.lastCheckedAt))}<br>${htmlEscape(globalCheck[f.sourceCheckStatus]??f.sourceCheckReason??'待確認')}</td></tr>`).join('')}</table><p class="note">988A／990A 採用來源明示持股日期，不減一天。來源已檢查但尚未公布新持股，與採集尚未執行會分開記錄；海外來源時程尚待累積核對。</p></section>
 <section><h2>截止點結果</h2><table><tr><th>截止點</th><th>結果</th><th>本次驗收時間</th></tr>${deadlines.map(d=>`<tr><td>${htmlEscape(taipei(d.window.cutoffAt))} ${d.window.checkpoint==='midnight'?'主要目標':'最後補救'}</td><td>${statusText[d.assessment.status]??'未知'}</td><td>${htmlEscape(taipei(report.startedAt))}${d.window.timing==='late'?' · 延後執行':''}</td></tr>`).join('')}</table><p class="note">補齊後仍保留原截止缺失。初次接管以前，缺少可驗證的歷史證據時，會記錄為待確認，不宣稱準時成功。</p></section>
 <section><h2>仍需處理</h2>${(a.issues??[]).length?`<ul>${a.issues.map(i=>`<li>${htmlEscape(i.symbol??'')}${i.symbol?'：':''}${htmlEscape(i.code)}${i.expectedAsOf?' · 應有 '+htmlEscape(i.expectedAsOf):''}${i.actualAsOf?'，實際 '+htmlEscape(i.actualAsOf):''}${i.reason?' · '+htmlEscape(i.reason):''}</li>`).join('')}</ul>`:'<p>目前未發現待補齊項目。</p>'}<p>${report.recovery?'本輪補救：'+htmlEscape(report.recovery.status):'本輪未執行額外補抓。'}</p><p class="note">受限官網不繞過驗證、不反覆碰撞；一般來源每輪只補抓一次，00406A 至少間隔六小時；988A／990A 成功採集至少間隔兩小時，失敗後至少間隔一小時。來源持續不可用時保留舊資料與缺失紀錄。</p></section>
 <section><h2>發布核對</h2><p>正式版驗證：${htmlEscape(taipei(report.publication?.checkedAt??report.publication?.completedAt))}<br>朋友版完成：${htmlEscape(taipei(report.preview?.completedAt))}<br>兩版資料指紋：<code>${htmlEscape(report.publication?.contentId??'尚未確認')}</code></p><p>證據目錄：<code>${htmlEscape(report.evidenceDirectory)}</code></p></section></html>`;
}

async function runLockedRecovery(root,planFile){
 const node=readFileSync(join(root,'state/node-path'),'utf8').trim();
 return new Promise(resolveResult=>{
  const child=spawn('flock',['-n',join(root,'state/host-run.lock'),node,join(root,'collector/host-recovery.mjs'),'--root',root,'--plan',planFile],{stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';const timer=setTimeout(()=>child.kill('SIGTERM'),20*60000);
  child.stdout.on('data',b=>{stdout+=b;if(stdout.length>5e6)child.kill('SIGTERM');});child.stderr.on('data',b=>{stderr=(stderr+b).slice(-100000);});
  child.on('error',error=>{clearTimeout(timer);resolveResult({status:'failed',error:error.message});});
  child.on('close',code=>{clearTimeout(timer);const last=stdout.trim().split('\n').at(-1);let result;try{result=JSON.parse(last);}catch{result={status:code===1?'host_busy':'failed',exitCode:code,error:stderr.slice(-500)};}resolveResult(result);});
 });
}

export async function resumeFriend(root,publication,preview,{probe=inspectPreview,dispatch=dispatchPreview,wait=delay,now=iso,maxWaits=16}={}){
 if(publication?.verified!==true||publication.status!=='verified'||!publication.contentId||!publication.runId)return {status:'not_attempted',reason:'formal_publication_unverified',preview};
 const matches=preview=>preview?.conclusion==='success'&&preview.sameContent===true&&preview.sourceContentId===publication.contentId&&(preview.request?.publicationRunId??preview.publicationRunId)===publication.runId;
 if(matches(preview))return {status:'already_complete',preview};
 let request=null;
 const sentAt=Date.parse(preview?.request?.checkedAt??''),requestRecent=preview?.request?.status==='requested'&&Number.isFinite(sentAt)&&Date.parse(now())-sentAt<10*60000&&Date.parse(now())>=sentAt;
 if(!preview?.active&&!requestRecent){
  const report={runId:publication.runId,publication};request=dispatch(report);
  const file=join(root,'state/host-audit/preview-requests',now().replace(/[:.]/g,'-')+'.json');
  mkdirSync(resolve(file,'..'),{recursive:true});writeFileSync(file,JSON.stringify({runId:publication.runId,publication,previewSync:request},null,2),{flag:'wx'});
  if(request.status!=='requested')return {status:'request_failed',request,preview};
 }
 for(let i=0;i<maxWaits;i++){
  await wait(15000);preview=await probe({...publication,...(request?{request}:{} )},{root});
  if(matches(preview))return {status:'completed',request,preview};
 }
 return {status:'pending',request,preview};
}

export async function runHostAudit(root,{readOnly=false,now=()=>new Date(),capture=captureHostEvidence,probe=inspectPreview,recover=runLockedRecovery,resume=resumeFriend}={}){
 const startedAt=now().toISOString(),window=resolveAuditWindow(now()),state=join(root,'state/host-audit');mkdirSync(state,{recursive:true});
 const report={schemaVersion:1,execution:'deterministic_program',startedAt,readOnly,window,deadlines:[],recovery:null};
 const evidence=await capture(root,{now:now()});report.evidenceDirectory=evidence.directory;
 let input=evidence.current;report.publication=input.publication;report.preview=input.preview;
 const windows=['midnight','morning'].map(checkpoint=>resolveAuditWindow(now(),{checkpoint})).filter(w=>w.cutoffReached);
 for(const w of windows){
  const receipts=(evidence.receipts??[]).filter(r=>Date.parse(r.verifiedAt??r.publication?.checkedAt??r.proof?.checkedAt)<Date.parse(w.cutoffAt)).sort((a,b)=>Date.parse(b.verifiedAt??b.proof?.checkedAt)-Date.parse(a.verifiedAt??a.proof?.checkedAt));
  let assessment;
  if(receipts.length){try{const saved=await loadReceiptData(root,receipts[0]);saved.preview=await probe({...saved.publication,request:saved.preview?.request??saved.publication.request},{root,directory:join(evidence.directory,'deadline-'+w.checkpoint)});assessment=assessHostData({...saved,window:w,atDeadline:true});}catch(error){assessment={status:'unverified',issues:[{code:'CUTOFF_ARCHIVE_UNVERIFIED',stage:'evidence',severity:'unverified',reason:String(error.message).slice(0,300)}],warnings:[],funds:[]};}}
  else assessment={status:'unverified',issues:[{code:'CUTOFF_PUBLICATION_EVIDENCE_MISSING',stage:'publication',severity:'unverified'}],warnings:[],funds:[]};
  const originalFile=join(state,'cutoffs',w.localDate+'-'+w.checkpoint+'.json');
  const item={window:w,assessment,evidenceDirectory:evidence.directory,observedAt:startedAt};
  if(existsSync(originalFile)){const original=optional(originalFile);item.reassessment=assessment;item.assessment=original?.assessment??{status:'unverified',issues:[{code:'ORIGINAL_CUTOFF_RECORD_UNVERIFIED',stage:'evidence',severity:'unverified'}],funds:[]};item.original=original;item.originalEvidencePreserved=true;}
  else {mkdirSync(resolve(originalFile,'..'),{recursive:true});writeFileSync(originalFile,JSON.stringify(item,null,2),{flag:'wx'});}
  report.deadlines.push(item);
 }
 report.current=assessHostData({...input,window,atDeadline:false});
 const previous=optional(join(state,'last-recovery-attempt.json'));
 const plan=planHostRecovery(report.current,window,{now:now(),previous});
 report.recoveryPlan=plan;
 if(!readOnly&&plan.allowed&&!plan.noWork&&input.evidenceVerified===true){
  write(join(state,'last-recovery-attempt.json'),{startedAt,targetAsOf:window.targetAsOf});
  if(plan.previewOnly)report.recovery=await resume(root,input.publication,input.preview);
  else {
   const planFile=join(evidence.directory,'recovery-plan.json');write(planFile,plan);report.recovery=await recover(root,planFile);
   if(report.recovery.publication?.verified===true){
    const publication={...report.recovery.publication,request:report.recovery.previewSync};
    const observed=await probe(publication,{root,directory:join(evidence.directory,'recovery-preview')});
    report.friendRecovery=report.recovery.previewSync?.status==='requested'?await resume(root,publication,{...observed,active:true}):{status:'request_failed',preview:observed};
   }
  }
  // Capture the actual post-recovery state separately. Never rewrite cutoff data.
  const after=await capture(root,{now:now()});input=after.current;report.afterEvidenceDirectory=after.directory;
  report.currentWindow=resolveAuditWindow(now(),{checkpoint:window.checkpoint});
  report.current=assessHostData({...input,window:report.currentWindow,atDeadline:false});report.publication=input.publication;report.preview=input.preview;
 }
 report.finishedAt=now().toISOString();report.currentDataComplete=report.current.status==='complete';
 report.status=report.currentDataComplete?'verified_current':report.recovery?.status==='host_busy'?'deferred_host_busy':'needs_attention';
 const attemptFile=join(evidence.directory,'audit-result.json');writeFileSync(attemptFile,JSON.stringify(report,null,2),{flag:'wx'});
 write(join(state,'latest.json'),report);write(join(state,'latest.html'),renderAuditReport(report));
 return report;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const index=process.argv.indexOf('--root');if(index<0)throw Error('Expected --root');const root=resolve(process.argv[index+1]);
 try{const report=await runHostAudit(root,{readOnly:process.argv.includes('--read-only')});console.log(JSON.stringify({status:report.status,targetAsOf:report.window.targetAsOf,current:report.current.status,recovery:report.recovery?.status??'not_needed',report:join(root,'state/host-audit/latest.html')}));process.exitCode=report.currentDataComplete?0:2;}
 catch(error){const result={schemaVersion:1,status:'audit_incomplete',execution:'deterministic_program',checkedAt:iso(),finishedAt:iso(),error:String(error.message).slice(0,500),current:{status:'unverified',issues:[{code:'AUDIT_EXECUTION_FAILED',stage:'audit',reason:String(error.message).slice(0,500)}],funds:[]}};const dir=join(root,'state/host-audit');write(join(dir,'last-error.json'),result);write(join(dir,'latest.json'),result);write(join(dir,'latest.html'),renderAuditReport(result));console.error(JSON.stringify(result));process.exitCode=3;}
}
