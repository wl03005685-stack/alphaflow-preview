import {twseSession,TWSE_CALENDAR_SOURCE,TWSE_CALENDAR_REVIEWED_ON} from '../web/trading-calendar.mjs';
import {validateSnapshot} from '../server/engine.mjs';
import {validateThirdPartyHoldings} from '../web/third-party-data.js';
import {validateReviewedActions} from '../server/reviewed-actions-validation.mjs';

export const HOST_AUDIT_DOMESTIC_FUNDS=Object.freeze(['00981A','00403A','00405A','00982A','00400A','00980A','00985A','00999A','00415A','00992A','00993A','00984A','00995A','00987A','00410A','00408A','00994A','00407A','00996A','00991A','00406A']);
export const HOST_AUDIT_OVERSEAS_FUNDS=Object.freeze(['00988A','00990A']);
const DAY=86400000,TAIPEI=8*3600000,MIN_ASSETS=10_000_000_000;
export const GLOBAL_SOURCE_CHECK_MAX_AGE_HOURS=12;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const time=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(x)?Date.parse(x):NaN;
const positive=x=>typeof x==='number'&&Number.isFinite(x)&&x>0;
const dateBefore=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')-n*DAY).toISOString().slice(0,10);

function globalSourceCheck(check,{observed,cutoff,target,atDeadline}){
 const checked=time(check?.checkedAt),ageHours=Number.isFinite(checked)?(observed-checked)/3600000:null;
 const info={sourceCheckStatus:'not_checked',sourceCheckSource:check?.sourceKind??(check?'official':null),sourceCheckSourceUrl:check?.sourceUrl??null,lastCheckedAt:check?.checkedAt??null,lastCheckOutcome:check?.outcome??null,latestCheckedSourceAsOf:check?.latestOfficialAsOf??null,sourceCheckAgeHours:ageHours,sourceCheckMaxAgeHours:GLOBAL_SOURCE_CHECK_MAX_AGE_HOURS,sourceCheckFreshnessRule:`自實際驗收時間回溯 ${GLOBAL_SOURCE_CHECK_MAX_AGE_HOURS} 小時，且不早於目標交易日；截止驗收只採截止前紀錄。此門檻僅判是否查過來源，不更改持股基準日。`,sourceCheckReason:'沒有已記錄的完整來源檢查；不能以舊持股推定來源尚未更新。'};
 if(!check)return info;
 if(!Number.isFinite(checked)||checked>observed)return {...info,sourceCheckStatus:'check_time_unverified',sourceCheckReason:'來源檢查時間無效或晚於實際驗收時間。'};
 if(atDeadline&&checked>=cutoff)return {...info,sourceCheckStatus:'checked_after_cutoff',sourceCheckReason:'來源檢查在截止後才執行，不列入原截止結果。'};
 if(ageHours>GLOBAL_SOURCE_CHECK_MAX_AGE_HOURS||!target||checked<Date.parse(target+'T00:00:00+08:00'))return {...info,sourceCheckStatus:'stale_check',sourceCheckReason:`最近檢查距驗收超過 ${GLOBAL_SOURCE_CHECK_MAX_AGE_HOURS} 小時，或早於目標交易日；需要重新確認來源。`};
 if(check.outcome==='failed'||check.outcome==='not_available')return {...info,sourceCheckStatus:'failed',sourceCheckReason:'最近來源檢查失敗或未提供資料；不等同已確認來源日期未變。'};
 if(check.outcome==='no_new_data')return {...info,sourceCheckStatus:'checked_unchanged',sourceCheckReason:`最近 ${GLOBAL_SOURCE_CHECK_MAX_AGE_HOURS} 小時內已實際檢查完整來源，回報日期未變；不代表目標日持股已取得。`};
 if(check.outcome==='acquired')return {...info,sourceCheckStatus:'checked_acquired',sourceCheckReason:`最近 ${GLOBAL_SOURCE_CHECK_MAX_AGE_HOURS} 小時內已實際取得完整來源；是否補齊仍以持股基準日判定。`};
 return {...info,sourceCheckStatus:'not_checked',sourceCheckReason:'沒有成功完成來源採集的結果，不能當作已確認最新日期。'};
}

/** A checkpoint is anchored to the actual Taipei date, never to a future run. */
export function resolveAuditWindow(now=new Date(),{checkpoint}={}){
 const observed=new Date(now);if(!Number.isFinite(observed.getTime()))throw Error('Invalid audit observation time');
 const local=new Date(observed.getTime()+TAIPEI),localDate=local.toISOString().slice(0,10);
 checkpoint??=local.getUTCHours()<8?'midnight':'morning';
 if(!['midnight','morning'].includes(checkpoint))throw Error('Unknown audit checkpoint');
 const hour=checkpoint==='morning'?'08':'00',cutoffAt=new Date(localDate+'T'+hour+':00:00+08:00').toISOString(),scheduledAt=new Date(localDate+'T'+hour+':05:00+08:00').toISOString();
 const scheduleDelayMs=observed.getTime()-Date.parse(scheduledAt),checkedDates=[];
 let known=twseSession(localDate).known,targetAsOf=null,reason=known?'Previous verified Taiwan trading day':'Annual trading calendar is unverified';
 if(known)for(let i=1;i<=40;i++){
  const date=dateBefore(localDate,i),session=twseSession(date);checkedDates.push({date,...session});
  if(!session.known){known=false;reason='Previous trading day crosses an unverified calendar year';break;}
  if(session.open){targetAsOf=date;break;}
 }
 if(known&&!targetAsOf){known=false;reason='No verified previous trading day in the reviewed range';}
 return {schemaVersion:1,timezone:'Asia/Taipei',observedAt:observed.toISOString(),localDate,checkpoint,cutoffAt,scheduledAt,cutoffReached:observed.getTime()>=Date.parse(cutoffAt),timing:scheduleDelayMs<0?'early':scheduleDelayMs>0?'late':'on_time',scheduleDelayMs,targetAsOf,calendar:{known,reason,sourceUrl:TWSE_CALENDAR_SOURCE,reviewedOn:TWSE_CALENDAR_REVIEWED_ON,checkedDates}};
}

/** Pure assessment: the I/O layer proves which bytes belong to each publication.
 * A current assessment can show recovery, but never rewrites a deadline result. */
export function assessHostData({window,tracking,snapshots=[],market,actions,checks,publication,preview,atDeadline=true,evidenceVerified=false}={}){
 const issues=[],warnings=[],add=(code,stage,details={},severity='incomplete')=>issues.push({code,stage,severity,...details}),warn=(code,stage,details={})=>warnings.push({code,stage,...details});
 const target=window?.targetAsOf,observed=time(window?.observedAt),cutoff=time(window?.cutoffAt);
 let expectedWindow=null;try{expectedWindow=resolveAuditWindow(window.observedAt,{checkpoint:window.checkpoint});}catch{/* A malformed window is evidence failure, not a source failure. */}
 const windowValid=Number.isFinite(observed)&&Number.isFinite(cutoff)&&window?.calendar?.known===true&&expectedWindow?.calendar.known===true&&target===expectedWindow.targetAsOf&&window.cutoffAt===expectedWindow.cutoffAt;
 if(!windowValid)add('AUDIT_WINDOW_UNVERIFIED','calendar',{},'unverified');
 if(evidenceVerified!==true)add('EVIDENCE_NOT_VERIFIED','evidence',{},'unverified');
 if(!atDeadline)warn('CURRENT_STATE_IS_NOT_DEADLINE_EVIDENCE','evidence',{cutoffAt:window?.cutoffAt??null});
 const metadata=Array.isArray(tracking?.snapshots)?tracking.snapshots:[],known=new Set([...HOST_AUDIT_DOMESTIC_FUNDS,...HOST_AUDIT_OVERSEAS_FUNDS]);
 const fundChecks=checks?.funds??checks??{};
 const tracked=new Set([...metadata.map(s=>s.fundSymbol),...(Array.isArray(snapshots)?snapshots:[]).map(s=>s?.fundSymbol),...Object.keys(object(fundChecks)?fundChecks:{}).filter(s=>/^\d{4,6}[A-Z]?$/.test(s)),...Object.keys(tracking?.thirdPartyHoldings??{})].filter(Boolean));
 if(!tracked.size)add('TRACKING_EVIDENCE_MISSING','scope',{},'unverified');
 for(const symbol of tracked)if(!known.has(symbol))warn('UNREVIEWED_FUND_REGION','scope',{symbol});
 const byFund=new Map();
 for(const original of Array.isArray(snapshots)?snapshots:[]){
  if(!original||!known.has(original.fundSymbol)||!target||original.asOf>target)continue;
  try{
   const s=validateSnapshot(original);
   if(s.dataKind!=='real'||s.coverage!=='full_equity'||!/(^|[._-])official([._-]|$)/.test(s.sourceId))throw Error('Not a complete official equity snapshot');
   const list=byFund.get(s.fundSymbol)??[];list.push(original);byFund.set(s.fundSymbol,list);
  }catch(error){add('SNAPSHOT_EVIDENCE_INVALID','holdings',{symbol:original.fundSymbol,asOf:original.asOf??null,reason:error.message},'unverified');}
 }
 for(const list of byFund.values())list.sort((a,b)=>a.asOf.localeCompare(b.asOf));
 const scopeRows=[...tracked].filter(s=>HOST_AUDIT_DOMESTIC_FUNDS.includes(s)).map(symbol=>{
  const latest=byFund.get(symbol)?.at(-1),assets=positive(latest?.observation?.netAssetsTwd)&&latest.observation.netAssetsTwd<=1e15?latest.observation.netAssetsTwd:null;
  if(assets===null)add('FUND_SCALE_UNVERIFIED','scope',{symbol,asOf:latest?.asOf??null,targetAsOf:target??null},'unverified');
  return {symbol,asOf:latest?.asOf??null,assetsTwd:assets,eligible:assets!==null&&assets>=MIN_ASSETS};
 }).sort((a,b)=>(b.assetsTwd??-1)-(a.assetsTwd??-1)||a.symbol.localeCompare(b.symbol));
 const eligibleSymbols=scopeRows.filter(r=>r.eligible).map(r=>r.symbol),scope={rows:scopeRows,eligibleSymbols,domesticCount:eligibleSymbols.length,minimumAssetsTwd:MIN_ASSETS};
 let backup={},backupError=null;const backupErrors={};
 if(tracking?.thirdPartyHoldings!==undefined){
  if(!object(tracking.thirdPartyHoldings)){
   backupError='Third-party feed is not an object';for(const symbol of ['00406A',...HOST_AUDIT_OVERSEAS_FUNDS])backupErrors[symbol]=backupError;
  }else for(const [symbol,group] of Object.entries(tracking.thirdPartyHoldings))try{Object.assign(backup,validateThirdPartyHoldings({[symbol]:group},{now:Number.isFinite(observed)?observed:0}));}catch(error){backupErrors[symbol]=error.message;}
  backupError=backupErrors['00406A']??backupError;
 }
 const funds=[],effective=new Map();
 for(const symbol of eligibleSymbols){
  const saved=byFund.get(symbol)??[],latest=saved.at(-1),official=saved.find(s=>s.asOf===target),check=fundChecks[symbol];
  const candidate=symbol==='00406A'?backup[symbol]?.series.find(s=>s.asOf===target):null;
  const officialCapture=official?.retrievedAt??official?.observation?.retrievedAt??official?.observation?.capturedAt;
  const officialCaptureInvalid=officialCapture!==undefined&&(!Number.isFinite(time(officialCapture))||time(officialCapture)>observed),backupCaptureInvalid=candidate&&time(candidate.retrievedAt)>observed;
  const officialTooLate=atDeadline&&Number.isFinite(time(officialCapture))&&time(officialCapture)>=cutoff;
  const backupTooLate=atDeadline&&candidate&&time(candidate.retrievedAt)>=cutoff;
  let chosen=official&&!officialTooLate&&!officialCaptureInvalid?official:null,source=chosen?'official':null;
  if(!chosen&&candidate&&!backupTooLate&&!backupCaptureInvalid){chosen=candidate;source='third_party';}
  const row={symbol,officialAsOf:latest?.asOf??null,effectiveAsOf:chosen?.asOf??latest?.asOf??null,source:source??'missing',complete:Boolean(chosen),rowCount:chosen?.rowCount??null,sourceId:source==='third_party'?backup[symbol].sourceId:chosen?.sourceId??null,sourceUrl:source==='third_party'?backup[symbol].sourceUrl:chosen?.sourceUrl??null,scopeAsOf:scopeRows.find(r=>r.symbol===symbol).asOf,scopeAssetsTwd:scopeRows.find(r=>r.symbol===symbol).assetsTwd,fundUnits:chosen?.fundUnits??null,netAssetsTwd:source==='official'?chosen.observation?.netAssetsTwd??null:null};
  if(source==='third_party'){
   for(const key of ['provisionalAsOf','sourceDisplayedDate','sourceDateAhead','retrievedAt','dateConfidence','dateRule','dateRuleConfirmedBySource','dateStatus','calendarReview'])row[key]=chosen[key];
   warn('PROVISIONAL_THIRD_PARTY_DATE','holdings',{symbol,asOf:chosen.asOf,dateConfidence:chosen.dateConfidence,dateStatus:chosen.dateStatus,calendarReview:chosen.calendarReview});
  }
  if(chosen){
   effective.set(symbol,chosen);
   if(check?.outcome==='failed')warn('SOURCE_RECHECK_FAILED_DATA_PRESENT','holdings',{symbol,checkedAt:check.checkedAt??null,source});
  }else{
   if(officialCaptureInvalid||backupCaptureInvalid)add('HOLDINGS_CAPTURE_TIME_UNVERIFIED','holdings',{symbol,targetAsOf:target},'unverified');
   else if(officialTooLate||backupTooLate)add('HOLDINGS_CAPTURE_AFTER_CUTOFF','holdings',{symbol,targetAsOf:target,cutoffAt:window.cutoffAt,retrievedAt:officialTooLate?officialCapture:candidate.retrievedAt});
   else if(symbol==='00406A'&&backupError)add('THIRD_PARTY_EVIDENCE_INVALID','holdings',{symbol,reason:backupError},'unverified');
   else add('HOLDINGS_TARGET_MISSING','holdings',{symbol,expectedAsOf:target,actualAsOf:latest?.asOf??null,lastCheckOutcome:check?.outcome??null,reason:check?.outcome==='failed'&&/限制|403|blocked|restrict/i.test(check.reason??'')?'source_restriction':check?.outcome==='failed'?'collection_failed':'missing_target_date'});
  }
  funds.push(row);
 }
 if(backupError&&funds.every(f=>f.symbol!=='00406A'||f.source==='official'))warn('UNUSED_THIRD_PARTY_EVIDENCE_INVALID','holdings',{symbol:'00406A',reason:backupError});
 const overseas=HOST_AUDIT_OVERSEAS_FUNDS.map(symbol=>{
  const saved=byFund.get(symbol)??[],latest=saved.at(-1),assets=positive(latest?.observation?.netAssetsTwd)&&latest.observation.netAssetsTwd<=1e15?latest.observation.netAssetsTwd:null;
  const eligible=assets!==null&&assets>=MIN_ASSETS,requiredForCompletion=assets===null||eligible;
  const officialCheck=fundChecks[symbol],officialCheckTime=time(officialCheck?.checkedAt),usableOfficialCheckTime=Number.isFinite(officialCheckTime)&&officialCheckTime<=observed&&(!atDeadline||officialCheckTime<cutoff)?officialCheckTime:-Infinity;
  const latestBackupCheck=(backup[symbol]?.series??[]).filter(s=>Number.isFinite(time(s.retrievedAt))&&time(s.retrievedAt)<=observed&&(!atDeadline||time(s.retrievedAt)<cutoff)).sort((a,b)=>time(a.retrievedAt)-time(b.retrievedAt)).at(-1);
  const useBackupCheck=latestBackupCheck&&time(latestBackupCheck.retrievedAt)>usableOfficialCheckTime;
  const check=useBackupCheck?{checkedAt:latestBackupCheck.retrievedAt,outcome:'acquired',latestOfficialAsOf:latestBackupCheck.asOf,sourceKind:'third_party',sourceUrl:backup[symbol].sourceUrl}:officialCheck?{...officialCheck,sourceKind:'official',sourceUrl:latest?.sourceUrl??null}:null;
  const sourceCheck=globalSourceCheck(check,{observed,cutoff,target,atDeadline}),checkedSnapshotAsOf=useBackupCheck?latestBackupCheck.asOf:latest?.asOf;
  if(['checked_unchanged','checked_acquired'].includes(sourceCheck.sourceCheckStatus)&&check?.latestOfficialAsOf!==checkedSnapshotAsOf){
   const seenAsOf=check?.latestOfficialAsOf,newer=typeof seenAsOf==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(seenAsOf)&&Number.isFinite(Date.parse(seenAsOf))&&new Date(seenAsOf).toISOString().slice(0,10)===seenAsOf&&seenAsOf>(checkedSnapshotAsOf??'');
   sourceCheck.sourceCheckStatus=newer?'newer_source_not_published':'check_result_unverified';sourceCheck.sourceCheckReason=newer?'採集紀錄已有較新資料日，但已保存持股尚未包含，需檢查匯入或同步。':'來源檢查所記資料日與已保存官方持股不一致，不能判為日期未變。';
  }
  const validCapture=s=>{const captured=s?.retrievedAt??s?.observation?.retrievedAt??s?.observation?.capturedAt;return captured===undefined||Number.isFinite(time(captured))&&time(captured)<=observed&&(!atDeadline||time(captured)<cutoff);};
  const official=saved.filter(validCapture).at(-1),candidates=(backup[symbol]?.series??[]).filter(s=>s.asOf<=target),candidate=candidates.filter(s=>Number.isFinite(time(s.retrievedAt))&&time(s.retrievedAt)<=observed&&(!atDeadline||time(s.retrievedAt)<cutoff)).at(-1);
  let chosen=official??null,source=chosen?'official':'missing';
  if(candidate&&(!chosen||candidate.asOf>chosen.asOf)){chosen=candidate;source='third_party';}
  const complete=Boolean(chosen&&chosen.asOf===target),recentSuccess=['checked_unchanged','checked_acquired'].includes(sourceCheck.sourceCheckStatus);
  const row={symbol,region:'global',targetAsOf:target??null,officialAsOf:latest?.asOf??null,latestAsOf:latest?.asOf??null,effectiveAsOf:chosen?.asOf??null,scopeAsOf:latest?.asOf??null,scopeAssetsTwd:assets,eligible,requiredForCompletion,requiredForDomesticCompletion:false,source,sourceId:source==='third_party'?backup[symbol].sourceId:chosen?.sourceId??null,sourceUrl:source==='third_party'?backup[symbol].sourceUrl:chosen?.sourceUrl??null,rowCount:chosen?.rowCount??null,fundUnits:source==='official'?chosen?.fundUnits??null:null,netAssetsTwd:source==='official'?chosen?.observation?.netAssetsTwd??null:null,...sourceCheck,complete:eligible?complete:assets===null?false:true,status:!requiredForCompletion?'below_scale_threshold':complete?'target_available':recentSuccess&&chosen?'pending_source_update':chosen?'needs_source_check':'missing_holdings',dataStatus:complete?'target_available':recentSuccess&&chosen?'pending_source_update':chosen?'freshness_unverified':'missing_holdings',reason:complete?(source==='third_party'?'較新第三方完整持股已達目標日，未要求官方同日資料才能使用。':'官方完整持股已達目標日。'):recentSuccess&&chosen?'來源已實際檢查，但持股日期尚未達目標；列來源待更新，不能算已補齊。':sourceCheck.sourceCheckReason};
  if(source==='third_party'){
   for(const key of ['provisionalAsOf','sourceDisplayedDate','sourceDateAhead','retrievedAt','dateConfidence','dateRule','dateRuleConfirmedBySource','dateStatus','calendarReview'])row[key]=chosen[key];
   warn('GLOBAL_THIRD_PARTY_HOLDINGS_USED','global_holdings',{symbol,asOf:chosen.asOf,officialAsOf:latest?.asOf??null,dateConfidence:chosen.dateConfidence});
  }
  if(assets===null)add('GLOBAL_FUND_SCALE_UNVERIFIED','global_scope',{symbol,asOf:latest?.asOf??null},'unverified');
  if(eligible&&!complete){
   const laterCandidate=candidates.some(s=>s.asOf===target&&atDeadline&&time(s.retrievedAt)>=cutoff),futureCandidate=candidates.some(s=>s.asOf===target&&time(s.retrievedAt)>observed);
   const officialCapturedAt=latest?.retrievedAt??latest?.observation?.retrievedAt??latest?.observation?.capturedAt,invalidOfficial=latest?.asOf===target&&!validCapture(latest);
   if(futureCandidate||invalidOfficial&&(!Number.isFinite(time(officialCapturedAt))||time(officialCapturedAt)>observed))add('GLOBAL_HOLDINGS_CAPTURE_TIME_UNVERIFIED','global_holdings',{symbol,expectedAsOf:target},'unverified');
   else if(laterCandidate||invalidOfficial)add('GLOBAL_HOLDINGS_CAPTURE_AFTER_CUTOFF','global_holdings',{symbol,expectedAsOf:target,cutoffAt:window?.cutoffAt});
   else if(backupErrors[symbol])add('GLOBAL_THIRD_PARTY_EVIDENCE_INVALID','global_holdings',{symbol,reason:backupErrors[symbol]},'unverified');
   else if(sourceCheck.sourceCheckStatus==='newer_source_not_published')add('GLOBAL_NEWER_SOURCE_NOT_PUBLISHED','global_holdings',{symbol,expectedAsOf:target,actualAsOf:chosen?.asOf??null,latestCheckedSourceAsOf:sourceCheck.latestCheckedSourceAsOf,reason:sourceCheck.sourceCheckReason});
   else if(chosen&&recentSuccess)add('GLOBAL_SOURCE_UPDATE_PENDING','global_holdings',{symbol,expectedAsOf:target,actualAsOf:chosen.asOf,reason:sourceCheck.sourceCheckStatus==='checked_unchanged'?'source_unchanged':'source_as_of_before_target',sourceCheckStatus:sourceCheck.sourceCheckStatus,lastCheckedAt:sourceCheck.lastCheckedAt});
   else if(chosen)add('GLOBAL_SOURCE_FRESHNESS_UNVERIFIED','global_holdings',{symbol,expectedAsOf:target,actualAsOf:chosen.asOf,sourceCheckStatus:sourceCheck.sourceCheckStatus,reason:sourceCheck.sourceCheckReason},'unverified');
   else add('GLOBAL_HOLDINGS_MISSING','global_holdings',{symbol,expectedAsOf:target,sourceCheckStatus:sourceCheck.sourceCheckStatus});
  }else if(requiredForCompletion&&complete&&(sourceCheck.sourceCheckStatus==='failed'||officialCheck?.outcome==='failed'&&usableOfficialCheckTime!==-Infinity))warn('GLOBAL_SOURCE_RECHECK_FAILED_DATA_PRESENT','global_holdings',{symbol,source,effectiveAsOf:chosen.asOf,lastCheckedAt:officialCheck?.outcome==='failed'?officialCheck.checkedAt:sourceCheck.lastCheckedAt});
  if(complete&&backupErrors[symbol])warn('UNUSED_GLOBAL_THIRD_PARTY_EVIDENCE_INVALID','global_holdings',{symbol,reason:backupErrors[symbol]});
  return row;
 });
 scope.globalRows=overseas.map(row=>({symbol:row.symbol,asOf:row.scopeAsOf,assetsTwd:row.scopeAssetsTwd,eligible:row.eligible,requiredForCompletion:row.requiredForCompletion}));
 scope.globalCount=overseas.filter(row=>row.eligible).length;scope.totalCount=scope.domesticCount+scope.globalCount;scope.globalEligibleSymbols=overseas.filter(row=>row.eligible).map(row=>row.symbol);scope.allEligibleSymbols=[...scope.eligibleSymbols,...scope.globalEligibleSymbols];
 const requiredFundSymbols=[...eligibleSymbols].sort(),requiredConstituentSymbols=[...new Set([...effective.values()].flatMap(s=>s.holdings.filter(h=>/^\d{4}$/.test(h.symbol)&&h.shares>0).map(h=>h.symbol)))].sort();
 const prices={requiredFundSymbols,requiredConstituentSymbols,missingFundSymbols:[],missingConstituentSymbols:[],missingSymbols:[],recheckFailedButPresent:[],complete:false};
 const marketEvidence=object(market)&&object(market.fundPrices)&&object(market.constituents);
 if(!marketEvidence)add('MARKET_EVIDENCE_MISSING','prices',{},'unverified');
 else for(const [group,symbols,missing] of [['fundPrices',requiredFundSymbols,prices.missingFundSymbols],['constituents',requiredConstituentSymbols,prices.missingConstituentSymbols]])for(const symbol of symbols){
  const rows=market[group][symbol]?.rows,targetRows=Array.isArray(rows)?rows.filter(r=>r.date===target):[];
  if(targetRows.length!==1||!positive(targetRows[0]?.close)){missing.push(symbol);add('PRICE_TARGET_MISSING','prices',{symbol,group,expectedAsOf:target,actualAsOf:Array.isArray(rows)?rows.at(-1)?.date??null:null,classification:'needs_review',recovery:'review_trading_status_before_fetch'});}
 }
 prices.missingSymbols=[...new Set([...prices.missingFundSymbols,...prices.missingConstituentSymbols])].sort();prices.complete=marketEvidence&&prices.missingSymbols.length===0;
 const marketRefresh=checks?.marketRefresh??tracking?.collection?.marketRefresh;
 for(const failed of Array.isArray(marketRefresh?.failed)?marketRefresh.failed:[]){
  const symbol=typeof failed==='string'?failed:failed.symbol;
  if([...requiredFundSymbols,...requiredConstituentSymbols].includes(symbol)&&!prices.missingSymbols.includes(symbol)&&marketEvidence){prices.recheckFailedButPresent.push(symbol);warn('PRICE_RECHECK_FAILED_DATA_PRESENT','prices',{symbol});}
 }
 const actionResult={through:actions?.through??null,complete:false};
 try{validateReviewedActions(actions,{now:Number.isFinite(observed)?observed:0});actionResult.complete=Boolean(target&&actions.through>=target);if(!actionResult.complete)add('ACTIONS_TARGET_MISSING','actions',{expectedThrough:target,actualThrough:actions.through});}
 catch(error){add('ACTIONS_EVIDENCE_UNVERIFIED','actions',{reason:error.message},'unverified');}
 const publicationResult={verified:(publication?.verified===true||(publication?.verified===undefined&&publication?.status==='verified'))&&(publication?.status===undefined||publication.status==='verified'),contentId:publication?.contentId??null,runId:publication?.runId??null,completedAt:publication?.completedAt??publication?.checkedAt??null,complete:false};
 if(publication?.status==='failed')add('PUBLICATION_FAILED','publication');
 else if(!publicationResult.verified||!/^\w[\w-]{0,99}$/.test(publicationResult.runId??'')||!/^[a-f0-9]{64}$/.test(publicationResult.contentId??''))add('PUBLICATION_EVIDENCE_UNVERIFIED','publication',{},'unverified');
 else if(!Number.isFinite(time(publicationResult.completedAt))||time(publicationResult.completedAt)>observed)add('PUBLICATION_TIME_UNVERIFIED','publication',{},'unverified');
 else if(atDeadline&&time(publicationResult.completedAt)>=cutoff)add('PUBLICATION_AFTER_CUTOFF','publication',{completedAt:publicationResult.completedAt,cutoffAt:window?.cutoffAt});
 else publicationResult.complete=true;
 const request=preview?.request??{},previewResult={conclusion:preview?.conclusion??null,sourceContentId:preview?.sourceContentId??null,completedAt:preview?.completedAt??null,publicationRunId:request.publicationRunId??preview?.publicationRunId??null,sameContent:false,complete:false};
 if(previewResult.conclusion&&previewResult.conclusion!=='success')add('PREVIEW_NOT_COMPLETE','preview',{conclusion:previewResult.conclusion});
 else if(previewResult.conclusion!=='success'||!previewResult.sourceContentId||!previewResult.publicationRunId)add('PREVIEW_EVIDENCE_UNVERIFIED','preview',{},'unverified');
 else if(!publicationResult.contentId||!publicationResult.runId)add('PREVIEW_CORRELATION_UNVERIFIED','preview',{},'unverified');
 else if(previewResult.sourceContentId!==publicationResult.contentId||preview?.sameContent===false)add('PREVIEW_CONTENT_MISMATCH','preview',{expectedContentId:publicationResult.contentId,actualContentId:previewResult.sourceContentId});
 else if(previewResult.publicationRunId!==publicationResult.runId)add('PREVIEW_PUBLICATION_RUN_MISMATCH','preview',{expectedRunId:publicationResult.runId,actualRunId:previewResult.publicationRunId});
 else if(request.status!==undefined&&request.status!=='requested')add('PREVIEW_REQUEST_UNVERIFIED','preview',{requestStatus:request.status},'unverified');
 else if(!Number.isFinite(time(previewResult.completedAt))||time(previewResult.completedAt)>observed)add('PREVIEW_TIME_UNVERIFIED','preview',{},'unverified');
 else if(atDeadline&&time(previewResult.completedAt)>=cutoff)add('PREVIEW_AFTER_CUTOFF','preview',{completedAt:previewResult.completedAt,cutoffAt:window?.cutoffAt});
 else{previewResult.sameContent=true;previewResult.complete=true;}
 const pending=windowValid&&atDeadline&&observed<cutoff;
 const evaluate=list=>pending?'pending':!windowValid||evidenceVerified!==true?'unverified':list.some(i=>i.severity==='incomplete')?'incomplete':list.length?'unverified':'complete';
 const status=evaluate(issues),domesticCompletionStatus=evaluate(issues.filter(i=>!HOST_AUDIT_OVERSEAS_FUNDS.includes(i.symbol))),globalCompletionStatus=evaluate(issues.filter(i=>HOST_AUDIT_OVERSEAS_FUNDS.includes(i.symbol)));
 return {schemaVersion:1,status,domesticCompletionStatus,globalCompletionStatus,mode:atDeadline?'deadline':'current',countsAsDeadlineResult:atDeadline&&windowValid&&!pending,window,issues,warnings,scope,funds,overseas,prices,actions:actionResult,publication:publicationResult,preview:previewResult};
}
