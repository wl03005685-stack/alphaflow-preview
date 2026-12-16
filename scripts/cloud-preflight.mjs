// Read-only issuer access test on a GitHub-hosted runner. Never publishes.
import {chromium} from 'playwright';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {SOURCES,SourceBlocked,visibleText,collectLatest} from '../scripts/latest-collectors.mjs';
import {collectCathayPublicAPI} from '../collector/cathay-public-api.mjs';
import {parseIssuer} from '../scripts/parse-issuer.mjs';
import {validateCollected} from '../scripts/register-snapshot.mjs';
const out=resolve('cloud-evidence');mkdirSync(out,{recursive:true});
const report={startedAt:new Date().toISOString(),runner:'github-hosted',readOnly:true,funds:{}};
const save=()=>writeFileSync(resolve(out,'report.json'),JSON.stringify(report,null,2));
const browser=await chromium.launch({headless:true}),blocked=new Set();
function adapt(value){return new Proxy(value,{get(t,k){const fn=t[k];if(typeof fn!=='function')return fn;return (...args)=>{const result=fn.apply(t,args.map(a=>a&&typeof a==='object'&&Object.hasOwn(a,'timeoutMs')?{...a,timeout:a.timeoutMs}:a));return result&&typeof result.click==='function'?adapt(result):result;};}});}
try{for(const [symbol,source] of Object.entries(SOURCES)){
 const host=new URL(source.url).hostname;let context;
 try{
  if(blocked.has(host))throw new SourceBlocked('Issuer already blocked this run');
  let capture;
  if(symbol==='00400A')capture=await collectCathayPublicAPI();
  else{context=await browser.newContext();const page=await context.newPage();page.setDefaultTimeout(20000);const tab={url:async()=>page.url(),playwright:adapt(page)};const response=await page.goto(source.url,{waitUntil:'domcontentloaded',timeout:45000});if([403,429].includes(response?.status())){blocked.add(host);throw new SourceBlocked('HTTP '+response.status());}await visibleText(tab);capture=await collectLatest(tab,symbol);}
  writeFileSync(resolve(out,symbol+'.json'),JSON.stringify(capture));const snapshot=parseIssuer(capture);validateCollected(snapshot);if(snapshot.fundSymbol!==symbol)throw Error('Wrong fund');
  report.funds[symbol]={status:'valid',asOf:snapshot.asOf,rows:snapshot.rows?.length??snapshot.holdings?.length,checkedAt:new Date().toISOString()};
 }catch(e){if(e instanceof SourceBlocked)blocked.add(host);report.funds[symbol]={status:e instanceof SourceBlocked?'restricted':'failed',error:String(e.message).slice(0,300),checkedAt:new Date().toISOString()};}
 finally{await context?.close();save();console.log(symbol,JSON.stringify(report.funds[symbol]));}
}}finally{await browser.close();report.finishedAt=new Date().toISOString();save();}
