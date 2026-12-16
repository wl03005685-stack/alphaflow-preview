import {refreshOverseas} from './overseas-refresh.mjs';
import {collectCathayPublicAPI} from './cathay-public-api.mjs';
import {dispatchPreview,recordPreviewRequest} from './preview-sync.mjs';
import {refreshMarketPrices} from './market-refresh.mjs';
import {refreshReviewedActions} from './actions-refresh.mjs';
import {writeRunState,missingCurrentDomestic,completedMarketTarget} from './run-state.mjs';
// External Node host only. This file is NOT used to control ChatGPT's browser.
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {writeFileSync,renameSync} from 'node:fs';
import {runDaily} from '../scripts/daily-runner.mjs';
import {syncPublishedData,publishDailyData} from './publisher.mjs';
import {SOURCES,SourceBlocked,collectLatest,visibleText} from '../scripts/latest-collectors.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const startedAt=new Date().toISOString(),scheduled=process.argv.includes('--scheduled');
let browser;
try {
writeRunState(root,{startedAt,scheduled,phase:'sync'});
const base=await syncPublishedData(root);
writeRunState(root,{startedAt,scheduled,phase:'browser'});
browser=await chromium.launch({headless:true});
const blockedHosts=new Set();
// Translate only timeout option names; shared selectors and extraction stay identical.
function locatorAdapter(locator){return new Proxy(locator,{get(target,key){
 const value=target[key];if(typeof value!=='function')return value;
 return (...args)=>{
  const mapped=args.map(x=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.hasOwn(x,'timeoutMs')?{...x,timeout:x.timeoutMs}:x);
  const result=value.apply(target,mapped);
  return result&&typeof result==='object'&&typeof result.click==='function'?locatorAdapter(result):result;
 };
}});}
try{
 writeRunState(root,{startedAt,scheduled,phase:'collect'});
 const report=await runDaily({root,publish:async report=>{
  writeRunState(root,{startedAt,scheduled,phase:'corporate_actions'});
  try{report.actionsRefresh=await refreshReviewedActions(root);}catch(error){report.actionsRefresh={status:'failed',checkedAt:new Date().toISOString(),error:String(error.message).slice(0,400)};}
  writeRunState(root,{startedAt,scheduled,phase:'market_prices'});
  try{report.marketRefresh=await refreshMarketPrices(root,{skipCurrentThrough:completedMarketTarget()});}catch(error){report.marketRefresh={failed:true,message:String(error.message).slice(0,160)};}
  writeRunState(root,{startedAt,scheduled,phase:'publish'});return publishDailyData(root,report,base,{scheduled});
 },collect:async symbol=>{
  if(symbol==='00400A')return collectCathayPublicAPI();
  const source=SOURCES[symbol],host=new URL(source.url).hostname;
  if(blockedHosts.has(host))throw new SourceBlocked('Source requires manual verification');
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const page=await context.newPage();page.setDefaultTimeout(20000);
  const tab={url:async()=>page.url(),playwright:locatorAdapter(page)};
  try{
   // No stealth, proxy rotation, login, CAPTCHA solver or hidden API requests.
   const response=await page.goto(source.url,{waitUntil:'domcontentloaded',timeout:45000});
   if([403,429].includes(response?.status())){blockedHosts.add(host);throw new SourceBlocked('HTTP '+response.status()+'; source access restricted');}
   await page.locator('body').waitFor({state:'visible'});
   await visibleText(tab);
   return await collectLatest(tab,symbol);
  }catch(error){
   try{await visibleText(tab);}catch(block){if(block instanceof SourceBlocked){blockedHosts.add(host);throw block;}}
   throw error;
  }finally{await context.close();}
 }});
 try{report.overseasRefresh=await refreshOverseas(root);}catch(error){report.overseasRefresh={status:'failed',message:String(error.message).slice(0,240)};}
 report.pendingCurrentDay=missingCurrentDomestic(report);
 report.previewSync=dispatchPreview(report);
 report.previewRequestArchive=recordPreviewRequest(root,report);
 console.log(JSON.stringify(report,null,2));
 writeFileSync(resolve(root,'state/last-run.json.tmp'),JSON.stringify(report,null,2));renameSync(resolve(root,'state/last-run.json.tmp'),resolve(root,'state/last-run.json'));
 // A configured timer is not evidence of successful collection OR publication.
 process.exitCode=report.overseasRefresh?.status!=='verified'?6:report.publication.status!=='verified'?2:report.actionsRefresh?.status==='failed'?7:Object.values(report.funds).every(x=>x.outcome==='failed')?3:Object.values(report.funds).some(x=>x.outcome==='failed')?1:report.pendingCurrentDay.length?5:0;
 writeRunState(root,{startedAt,scheduled,phase:'finished',exitCode:process.exitCode,publication:report.publication.status,pendingCurrentDay:report.pendingCurrentDay});
 console.log('ALPHAFLOW_RUN_EXIT='+process.exitCode);
}finally{await browser.close();}
}catch(error){writeRunState(root,{startedAt,scheduled,phase:'fatal',errorType:error.name,message:String(error.message).slice(0,400)});throw error;}
