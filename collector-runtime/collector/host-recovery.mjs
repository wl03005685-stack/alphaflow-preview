// Bounded deterministic recovery. Called under the existing host flock only.
import {readFileSync,writeFileSync,existsSync,mkdirSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {parseIssuer} from '../scripts/parse-issuer.mjs';
import {validateCollected} from '../server/collected-validation.mjs';
import {ingestCaptures} from '../scripts/ingest-captures.mjs';
import {SOURCES,SourceBlocked,collectLatest,visibleText} from '../scripts/latest-collectors.mjs';
import {syncPublishedData,publishDailyData} from './publisher.mjs';
import {refreshMarketPrices} from './market-refresh.mjs';
import {refreshReviewedActions} from './actions-refresh.mjs';
import {dispatchPreview,recordPreviewRequest} from './preview-sync.mjs';
import {loadThirdPartyHoldings} from './third-party-data.mjs';
import {collectGlobalBackups} from './third-party-global.mjs';
import {collectCathayPublicAPI} from './cathay-public-api.mjs';

const sha=body=>createHash('sha256').update(body).digest('hex');
const json=file=>JSON.parse(readFileSync(file,'utf8'));
export function planHostRecovery(assessment,window,{now=new Date(),previous=null}={}){
 const blocked=new Set(['00400A','00406A']); // Known restricted official pages; no extra collisions.
 const valid=window.calendar?.known&&window.targetAsOf&&window.cutoffReached;
 const stale=(assessment.funds??[]).filter(row=>!row.complete).map(row=>row.symbol??row.fundSymbol).filter(s=>SOURCES[s]);
 const globalBackups=(assessment.overseas??[]).filter(row=>row.requiredForCompletion&&!row.complete).map(row=>row.symbol).filter(s=>['00988A','00990A'].includes(s));
 const priorAt=Date.parse(previous?.startedAt??'');
 const cooling=Number.isFinite(priorAt)&&now.getTime()-priorAt<15*60000;
 const prices=[...new Set(assessment.prices?.missingSymbols??[])].filter(s=>/^\d{4,6}[A-Z]?$/.test(s));
 const stages=new Set((assessment.issues??[]).map(row=>row.stage));
 return {schemaVersion:1,targetAsOf:window.targetAsOf,cutoffAt:window.cutoffAt,checkpoint:window.checkpoint,
  allowed:Boolean(valid&&!cooling),reason:!valid?'calendar_or_deadline_unverified':cooling?'fifteen_minute_recovery_cooldown':null,
  replaySymbols:stale,collectSymbols:stale.filter(s=>!blocked.has(s)).slice(0,3),
  manualSymbols:stale.filter(s=>blocked.has(s)),thirdParty00406A:stale.includes('00406A'),thirdPartyGlobal:globalBackups,
  priceSymbols:prices.slice(0,80),deferredPrices:prices.slice(80),
  actions:stages.has('actions')||assessment.actions?.complete===false,
  previewOnly:stages.has('preview')&&!stale.length&&!globalBackups.length&&!prices.length&&!stages.has('actions'),
  noWork:assessment.status==='complete'};
}

export async function collectOneOfficial(symbol,{launch}={}){
 if(symbol==='00400A'&&!launch)return collectCathayPublicAPI();
 const {chromium}=launch?{chromium:{launch}}:await import('playwright');
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();page.setDefaultTimeout(20000);
  const adapter=target=>new Proxy(target,{get(obj,key){const v=obj[key];if(typeof v!=='function')return v;return (...args)=>{const out=v.apply(obj,args.map(x=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.hasOwn(x,'timeoutMs')?{...x,timeout:x.timeoutMs}:x));return out&&typeof out==='object'&&typeof out.click==='function'?adapter(out):out;};}});
  const tab={url:async()=>page.url(),playwright:adapter(page)};
  await page.goto(SOURCES[symbol].url,{waitUntil:'domcontentloaded',timeout:45000});
  await visibleText(tab);
  return await collectLatest(tab,symbol); // Exactly one ordinary attempt; no retry or CAPTCHA bypass.
 }finally{await browser.close();}
}

export function replayOfficialCapture(root,symbol,targetAsOf,{directory}={}){
 const runs=join(root,'docs/collection-runs');if(!existsSync(runs))return null;
 for(const dir of readdirSync(runs).sort().reverse().slice(0,24)){
  const file=join(runs,dir,symbol+'.json');if(!existsSync(file))continue;
  try{
   const captures=json(file),capture=captures.find(c=>c.fundSymbol===symbol);
   if(!capture)continue;
   const parsed=validateCollected(parseIssuer(capture));if(parsed.asOf!==targetAsOf)continue;
   if(directory)writeFileSync(join(directory,symbol+'-replayed-capture.json'),readFileSync(file),{flag:'wx'});
   return ingestCaptures([capture],root)[0];
  }catch{/* Preserve the original and keep looking. Parsing conflicts are never overwritten. */}
 }
 return null;
}

export async function performHostRecovery(root,plan,{now=()=>new Date(),collect=collectOneOfficial,sync=syncPublishedData,publish=publishDailyData,prices=refreshMarketPrices,actions=refreshReviewedActions,run=spawnSync,dispatch=dispatchPreview,globalBackups=collectGlobalBackups}={}){
 if(!plan.allowed||plan.noWork)return {status:'not_needed',reason:plan.reason??'data_complete',actions:[]};
 const id='host-recovery-'+now().toISOString().replace(/\D/g,'')+'-'+randomUUID().slice(0,8),directory=join(root,'state/host-audit/recovery',id);
 mkdirSync(directory,{recursive:true});
 const report={schemaVersion:1,runId:id,execution:'deterministic_program',startedAt:now().toISOString(),targetAsOf:plan.targetAsOf,cutoffAt:plan.cutoffAt,actions:[],funds:{},publication:{status:'not_attempted'}};
 const save=()=>writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2));
 const protectedFiles=['state/last-run.json','state/task-status.json','web/collection-status.json','web/collection-checks.json'];
 const protectedBefore=Object.fromEntries(protectedFiles.filter(f=>existsSync(join(root,f))).map(f=>[f,sha(readFileSync(join(root,f)))]));
 for(const file of Object.keys(protectedBefore))writeFileSync(join(directory,file.replaceAll('/','__')),readFileSync(join(root,file)),{flag:'wx'});
 save();
 try{
  // Friend-only repair must not re-publish or roll back an already verified formal version.
  if(plan.previewOnly){report.status='preview_resume_required';return report;}
  const base=await sync(root);
  // Compare protected public state only after downloading the authoritative formal revision.
  const publicBefore=Object.fromEntries(protectedFiles.filter(f=>f.startsWith('web/')).map(f=>[f,sha(readFileSync(join(root,f)))]));
  let changed=false;
  for(const symbol of plan.replaySymbols){const r=replayOfficialCapture(root,symbol,plan.targetAsOf,{directory});if(r){report.funds[symbol]={outcome:r.replayed?'no_new_data':'acquired',path:r.path,latestOfficialAsOf:r.date};changed||=!r.replayed;report.actions.push({kind:'replayed_official_capture',symbol,...r});}}
  const blockedHosts=new Set();
  for(const symbol of plan.collectSymbols){
   if(report.funds[symbol])continue;
   const hostname=new URL(SOURCES[symbol].url).hostname;
   if(blockedHosts.has(hostname)){report.actions.push({kind:'restricted_host_skipped',symbol,manualRequired:true});continue;}
   try{const capture=await collect(symbol);writeFileSync(join(directory,symbol+'-capture.json'),JSON.stringify([capture],null,2),{flag:'wx'});const parsed=validateCollected(parseIssuer(capture));
    if(parsed.fundSymbol!==symbol||parsed.asOf!==plan.targetAsOf)throw Error('Source date does not match recovery target');
    const [r]=ingestCaptures([capture],root);changed||=!r.replayed;report.funds[symbol]={outcome:r.replayed?'no_new_data':'acquired',path:r.path,latestOfficialAsOf:r.date};report.actions.push({kind:'collected_official_once',symbol,...r});
   }catch(error){if(error instanceof SourceBlocked||/\b403\b|captcha|human verification/i.test(error.message))blockedHosts.add(hostname);report.actions.push({kind:'source_unavailable',symbol,reason:error instanceof SourceBlocked?'source_restricted':String(error.message).slice(0,200),manualRequired:true});}
  }
  for(const symbol of plan.manualSymbols)if(!report.funds[symbol])report.actions.push({kind:'restricted_official_source_skipped',symbol,manualRequired:symbol!=='00406A'});
  if(plan.thirdParty00406A){
   const r=run(process.execPath,[join(root,'collector/third-party-00406A/collect.mjs'),root],{encoding:'utf8',timeout:45000,maxBuffer:1024*1024});
   writeFileSync(join(directory,'third-party-intake.txt'),String(r.stdout??'')+String(r.stderr??''),{flag:'wx'});
   const old=json(join(root,'web/tracking-data.json')).thirdPartyHoldings;
   const loaded=loadThirdPartyHoldings(root,old);changed||=JSON.stringify(loaded.holdings)!==JSON.stringify(old);
   report.actions.push({kind:'third_party_six_hour_guard',exitCode:r.status,sourceDatesProvisional:true,rejected:loaded.rejected});
  }
  if(plan.thirdPartyGlobal?.length){
   const intake=await globalBackups(root,{now}),old=json(join(root,'web/tracking-data.json')).thirdPartyHoldings;
   const loaded=loadThirdPartyHoldings(root,old);changed||=JSON.stringify(loaded.holdings)!==JSON.stringify(old);
   report.actions.push({kind:'global_third_party_two_hour_guard',requestedSymbols:plan.thirdPartyGlobal,result:intake,rejected:loaded.rejected});
  }
  if(plan.priceSymbols.length){report.marketRefresh=await prices(root,{onlySymbols:plan.priceSymbols,budgetMs:180000});changed||=report.marketRefresh.appendedRows>0;report.actions.push({kind:'missing_prices_only',symbols:plan.priceSymbols,result:report.marketRefresh});}
  if(plan.actions){report.actionsRefresh=await actions(root);changed||=report.actionsRefresh.status==='refreshed';report.actions.push({kind:'official_actions_coverage',result:report.actionsRefresh});}
  // A recovery never rewrites scheduled collection evidence or its failure ledger.
  for(const [file,hash] of Object.entries(publicBefore))if(sha(readFileSync(join(root,file)))!==hash)throw Error('Protected scheduled public state changed: '+file);
  if(changed){
   const proof=await publish(root,report,base,{historyOnly:true});
   if(proof?.verified!==true||!/^[a-f0-9]{64}$/.test(proof.contentId??'')||proof.runId!==id)throw Error('Recovery publication was not verified for this run');
   for(const [file,hash] of Object.entries(publicBefore))if(sha(readFileSync(join(root,file)))!==hash)throw Error('Protected scheduled public state changed after publication: '+file);
   for(const file of ['state/last-run.json','state/task-status.json'])if(protectedBefore[file]&&sha(readFileSync(join(root,file)))!==protectedBefore[file])throw Error('Protected scheduled host state changed: '+file);
   report.publication={status:'verified',...proof};
   report.previewSync=dispatch(report);report.previewRequestArchive=recordPreviewRequest(root,report);report.actions.push({kind:'verified_publication',...proof});
   writeFileSync(join(root,'state/host-audit/recovery-preview-'+id+'.json'),JSON.stringify({publication:report.publication,previewSync:report.previewSync,runId:id},null,2),{flag:'wx'});
  }
  report.status=changed?'published_recovery':'no_new_valid_data';
 }catch(error){report.status='failed';report.error=String(error.message).slice(0,400);}
 finally{
  report.finishedAt=now().toISOString();
  report.protectedScheduledStateUnchanged=['state/last-run.json','state/task-status.json'].every(file=>!protectedBefore[file]||sha(readFileSync(join(root,file)))===protectedBefore[file]);
  if(!report.protectedScheduledStateUnchanged){report.status='failed';report.error='Protected scheduled host state changed; review preserved originals';}
  save();
 }
 return report;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const arg=name=>process.argv[process.argv.indexOf(name)+1];
 if(!process.argv.includes('--root')||!process.argv.includes('--plan'))throw Error('Expected --root and --plan');
 const root=resolve(arg('--root')),result=await performHostRecovery(root,json(arg('--plan')));
 console.log(JSON.stringify(result));process.exitCode=result.status==='failed'?2:0;
}
