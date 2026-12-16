// Runs inside the pinned public collector package on GitHub, never on the visitor's PC.
import fs from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {signedCollectorRequest,syncPublishedData} from './publisher.mjs';
const root=resolve('..'),state=resolve(root,'state');fs.mkdirSync(state,{recursive:true,mode:0o700});
const key=JSON.parse(process.env.ALPHAFLOW_CLOUD_PRIVATE_JWK??'null');
if(!key?.d||key.crv!=='P-256')throw Error('Cloud signing key is unavailable');
process.env.ALPHAFLOW_COLLECTOR_KEY_ID='cloud';
const runUrl=`https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
const mode=process.argv[2];
if(mode==='claim'){
 const result=await signedCollectorRequest('/api/update-control/claim',{...(process.env.REQUEST_ID?{requestId:process.env.REQUEST_ID}:{}),runUrl},key);
 if(result.claimed)fs.writeFileSync(resolve(state,'cloud-claim.json'),JSON.stringify(result));
 fs.appendFileSync(process.env.GITHUB_OUTPUT,`run=${Boolean(result.claimed)}\n`);
 console.log(result.claimed?'Cloud collection slot acquired.':'Skipped: another run or cooldown is active.');
}else if(mode==='prepare'){
 fs.writeFileSync(resolve(state,'private-key.json'),JSON.stringify(key),{mode:0o600,flag:'wx'});
 // The ZIP contains legacy display seeds, not a copy of today's immutable
 // collector history. Hydrate a fresh runner from the live manifest instead.
 // This branch is forbidden on existing host installs and restored histories.
 if(process.env.GITHUB_ACTIONS!=='true'||root!==resolve(process.env.GITHUB_WORKSPACE,'cloud')||fs.existsSync(resolve(root,'docs/collection-runs')))throw Error('Cold hydration requires a fresh GitHub runner');
 const web=resolve(root,'web'),seeds=fs.readdirSync(web).filter(n=>/^[a-zA-Z0-9-]+\.json$/.test(n));
 fs.writeFileSync(resolve(state,'bundled-seeds.json'),JSON.stringify(seeds.map(name=>({name,sha256:createHash('sha256').update(fs.readFileSync(resolve(web,name))).digest('hex')}))));
 for(const name of seeds)fs.unlinkSync(resolve(web,name));
 // Cache restore is into a brand-new runner: no process can own a cached lock.
 for(const dir of ['third-party-00406A','third-party-global/00988A','third-party-global/00990A']){
  const lock=resolve(state,dir,'.lock');if(fs.existsSync(lock))fs.rmdirSync(lock);
 }
 // Fetch current public records before using official comparisons or backup dates.
 await syncPublishedData(root);
 const tracking=JSON.parse(fs.readFileSync(resolve(root,'web/tracking-data.json')));
 const group=tracking.thirdPartyHoldings?.['00406A'];
 const retrieved=group?.series?.map(r=>r.retrievedAt).filter(Boolean).sort().at(-1);
 if(retrieved&&Date.now()-Date.parse(retrieved)<6*3600000){
  const dir=resolve(state,'third-party-00406A');fs.mkdirSync(dir,{recursive:true});
  const file=resolve(dir,'last-attempt.json'),old=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null;
  if(!old||Date.parse(old.checkedAt)<Date.parse(retrieved))fs.writeFileSync(file,JSON.stringify({checkedAt:retrieved,status:'published_observation_cooldown'}));
 }
}else if(mode==='finish'){
 const claimFile=resolve(state,'cloud-claim.json');if(!fs.existsSync(claimFile))process.exit(0);
 const claim=JSON.parse(fs.readFileSync(claimFile));
 const file=resolve(state,'last-run.json'),report=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null;
 const verified=report?.publication?.status==='verified'&&report.publication.verified===true&&report.publication.runId===report.runId;
 let preview={status:'not_verified'};
 if(verified&&report.previewSync?.status==='requested'){
  const until=Date.now()+8*60000;
  do{try{const r=await fetch('https://wl03005685-stack.github.io/alphaflow-preview/sync-status.json?cloud='+process.env.GITHUB_RUN_ID,{cache:'no-store',signal:AbortSignal.timeout(15000)});if(r.ok){const value=await r.json();if(value.sourceContentId===report.publication.contentId&&Date.parse(value.syncedAt)>=Date.parse(report.publication.checkedAt)){preview={status:'verified',sourceContentId:value.sourceContentId,syncedAt:value.syncedAt,checkedAt:new Date().toISOString()};break;}}}catch{}await new Promise(r=>setTimeout(r,15000));}while(Date.now()<until);
 }
 const failures=Object.entries(report?.funds??{}).filter(([,f])=>f.outcome==='failed').map(([symbol])=>symbol);
 const priceFailures=report?.marketRefresh?.failed;
 const otherGaps=Boolean(report?.actionsRefresh?.status==='failed'||(Array.isArray(priceFailures)?priceFailures.length>0:priceFailures)||report?.overseasRefresh?.status!=='verified');
 const status=!verified||preview.status!=='verified'?'failed':failures.length||report.pendingCurrentDay?.length||otherGaps?'partial':'completed';
 const receipt={requestId:claim.requestId,status,runUrl,publication:verified?{runId:report.runId,contentId:report.publication.contentId,checkedAt:report.publication.checkedAt}:null,preview};
 fs.writeFileSync(resolve(state,'cloud-result.json'),JSON.stringify({...receipt,sourceFailures:failures},null,2));
 await signedCollectorRequest('/api/update-control/receipt',receipt,key);
 fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,`## AlphaFlow cloud update\n\nResult: **${status}**\n\nFormal publication: ${verified?'verified':'not verified'}\n\nFriends site: ${preview.status}\n\nSources still requiring a fallback: ${failures.join(', ')||'none'}\n`);
 if(status==='failed')process.exitCode=1;
}else throw Error('Unknown cloud operation');
