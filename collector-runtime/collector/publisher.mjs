import {readFileSync,writeFileSync,mkdirSync,renameSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {collectorHash} from '../server/collector-protocol.mjs';
import {buildTimeline} from '../server/timeline.mjs';
import {buildUpdateStatus} from '../server/update-status.mjs';
import {validateCollected} from '../server/collected-validation.mjs';
import {validateSnapshot} from '../server/engine.mjs';
import {loadThirdPartyHoldings} from './third-party-data.mjs';
import {archiveVerifiedPublication} from './host-audit-evidence.mjs';

export const COLLECTOR_SITE='https://alphaflow-observation-lab.wl03005685.chatgpt.site';
export async function signedCollectorRequest(path,input,privateJwk,{fetcher=fetch,now=Date.now}={}){
 // Compress large staged JSON only in transit; the receiver verifies and stores
 // its original exact bytes. Sign the actual transmitted envelope as before.
 const payload=path==='/api/collector/stage'&&input.bodyEncoding===undefined&&typeof input.body==='string'&&Buffer.byteLength(input.body)>1024*1024
  ?{...input,body:gzipSync(Buffer.from(input.body,'utf8')).toString('base64'),bodyEncoding:'gzip-base64'}:input;
 const raw=JSON.stringify(payload),stamp=String(now());
 const key=await crypto.subtle.importKey('jwk',privateJwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
 const text='POST\n'+path+'\n'+stamp+'\n'+await collectorHash(raw);
 const signature=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,new TextEncoder().encode(text))).toString('base64');
 const result=await fetcher(COLLECTOR_SITE+path,{method:'POST',headers:{'Content-Type':'application/json','X-Collector-Time':stamp,'X-Collector-Signature':signature,...(process.env.ALPHAFLOW_COLLECTOR_KEY_ID==='cloud'?{'X-Collector-Key':'cloud'}:{})},body:raw,signal:AbortSignal.timeout(path==='/api/collector/commit'?180000:60000),redirect:'error'});
 if(!result.ok)throw Error('Publishing HTTP '+result.status+' at '+path);
 return result.json();
}
export async function getCollectorJson(path,fetcher=fetch,{wait=delay}={}){
 for(let attempt=1;attempt<=3;attempt++){
  try{
   const r=await fetcher(COLLECTOR_SITE+path,{cache:'no-store',signal:AbortSignal.timeout(60000),redirect:'error'});
   if(!r.ok)throw Object.assign(Error('Website HTTP '+r.status+' at '+path),{retryable:[500,502,503,504].includes(r.status),status:r.status});
   return await r.text();
  }catch(error){
   const network=['ETIMEDOUT','ECONNRESET','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(error.cause?.code??error.code)||['TimeoutError','AbortError'].includes(error.name);
   if(attempt===3||!error.retryable&&!network)throw error;
   const delayMs=attempt*1000;console.warn(JSON.stringify({event:'collector_read_retry',path,attempt,nextAttempt:attempt+1,delayMs,code:error.cause?.code??error.code??error.status??error.name}));await wait(delayMs);
  }
 }
}
function validateSyncManifest(state){
 if(!state||typeof state!=='object'||Array.isArray(state)||state.schemaVersion!==1||!/^[a-f0-9]{64}$/.test(state.contentId??'')||(state.runId!==undefined&&(typeof state.runId!=='string'||!state.runId||state.runId.length>200))||!Array.isArray(state.files)||!state.files.length||state.files.length>10000)throw Error('Invalid remote manifest');
 const seen=new Set();
 for(const f of state.files){
  if(!f||typeof f!=='object'||!/^\/[a-zA-Z0-9-]+\.json$/.test(f.path??'')||!/^[a-f0-9]{64}$/.test(f.sha256??'')||seen.has(f.path))throw Error('Invalid remote manifest entry');
  seen.add(f.path);
 }
 if(!seen.has('/catalog.json'))throw Error('Remote manifest is missing the catalog');
 return state;
}
const syncManifestIdentity=state=>JSON.stringify({runId:state.runId??null,contentId:state.contentId,files:state.files.map(f=>({path:f.path,sha256:f.sha256})).sort((a,b)=>a.path.localeCompare(b.path))});
export async function syncPublishedData(root,{fetcher=fetch}={}){
 // Validate the entire manifest before reading paths or issuing any file GET.
 const state=validateSyncManifest(JSON.parse(await getCollectorJson('/api/collector/current',fetcher)));
 const downloaded={},syncStats={cacheHits:0,downloaded:0,total:state.files.length};
 for(let i=0;i<state.files.length;i+=4)await Promise.all(state.files.slice(i,i+4).map(async f=>{
  let bytes=null;
  try{bytes=readFileSync(join(root,'web',f.path.slice(1)));}catch(error){if(error.code!=='ENOENT')throw error;}
  if(bytes!==null){
   // Hash actual bytes, never timestamps or a lossy decoded replacement string.
   if(createHash('sha256').update(bytes).digest('hex')===f.sha256){downloaded[f.path]=bytes.toString('utf8');syncStats.cacheHits++;return;}
   if(f.path.startsWith('/collected-'))throw Error('Local immutable history differs from website: '+f.path);
  }
  const body=await getCollectorJson(f.path+'?revision='+state.contentId,fetcher);if(await collectorHash(body)!==f.sha256)throw Error('Remote data changed during sync; retry next run');downloaded[f.path]=body;syncStats.downloaded++;
 }));
 // Preserve unpublished local snapshots from any earlier failed publication.
 const catalog=JSON.parse(downloaded['/catalog.json']);
 for(const file of readdirSync(join(root,'web')).filter(f=>/^collected-.*\.json$/.test(f))){
  const p='/'+file,body=readFileSync(join(root,'web',file),'utf8');
  if(downloaded[p]&&downloaded[p]!==body)throw Error('Local immutable history differs from website: '+p);
  if(!downloaded[p]){validateCollected(JSON.parse(body));downloaded[p]=body;catalog.snapshots.push({path:p});}
 }
 downloaded['/catalog.json']=JSON.stringify(catalog,null,2)+'\n';
 // No local file changes until all required bytes are available and the live
 // revision still has the same run, content ID and complete path/hash map.
 const current=validateSyncManifest(JSON.parse(await getCollectorJson('/api/collector/current',fetcher)));
 if(syncManifestIdentity(current)!==syncManifestIdentity(state))throw Error('Remote manifest changed during sync; retry next run');
 for(const [p,body] of Object.entries(downloaded)){const file=join(root,'web',p.slice(1));writeFileSync(file+'.tmp',body);renameSync(file+'.tmp',file);}
 return {...state,syncStats};
}
export async function prepareDailyAssets(root,report,{scheduled=false,historyOnly=false}={}){
 const assets={};for(const f of readdirSync(join(root,'web')).filter(f=>f.endsWith('.json')&&f!=='update-status.json'&&f!=='overseas-market-data.json'))assets['/'+f]={type:'application/json',body:readFileSync(join(root,'web',f),'utf8')};
 const catalog=JSON.parse(assets['/catalog.json'].body);
 const entries=catalog.snapshots.map(e=>({path:e.path,snapshot:JSON.parse(assets[e.path].body)}));
 const snapshots=[];
 for(const e of entries){const s=e.path.startsWith('/collected-')?validateCollected(e.snapshot):validateSnapshot(e.snapshot);snapshots.push({path:e.path,fundSymbol:s.fundSymbol,asOf:s.asOf,rowCount:s.rowCount,sourceUrl:s.sourceUrl,sha256:await collectorHash(assets[e.path].body)});}
 snapshots.sort((a,b)=>a.fundSymbol.localeCompare(b.fundSymbol)||a.asOf.localeCompare(b.asOf));
 const collection=JSON.parse(assets['/collection-status.json'].body);
 if(!historyOnly){
 collection.lastRunAt=report.startedAt;collection.lastRunMode=scheduled?'scheduled':'manual';
 if(scheduled){
  collection.scheduleStatus='每日 21:30、23:30、05:30、06:30、07:20、07:40（台灣時間）· 已收到排程模式執行';
  collection.lastScheduledRunAt=report.startedAt;
  collection.schedulerCheckedAt=report.startedAt;collection.schedulerLastTriggeredAt=report.startedAt;
 }else{
  collection.lastManualRunAt=report.startedAt;
  collection.scheduleStatus=collection.lastScheduledRunAt?'每日 21:30、23:30、05:30、06:30、07:20、07:40（台灣時間）· 保留上次排程模式紀錄':'已收到手動執行；舊版紀錄未區分模式，待下次排程核對';
  collection.schedulerCheckedAt=collection.lastScheduledRunAt??null;
  collection.schedulerLastTriggeredAt=collection.lastScheduledRunAt??null;
 }
 collection.schedulerNextRunAt=null;
 collection.description='固定程式採集，不使用 AI 模型；各基金失敗與資料日期分別記錄。';
 collection.lastRunResult='主機採集完成；發布結果由資料簽章與線上核對確認。';
 collection.lastSourceCheck=report.acquisitionFinishedAt;
 collection.marketRefresh=report.marketRefresh??null;
 collection.actionsRefresh=report.actionsRefresh??null;
 for(const [symbol,row] of Object.entries(report.funds)){const list=snapshots.filter(s=>s.fundSymbol===symbol);collection.sources[symbol]={...collection.sources[symbol],latestSavedAsOf:list.at(-1)?.asOf??null,result:list.length+' 個完整持股資料日；'+row.reason,...(row.outcome!=='failed'?{lastObservedOn:row.checkedAt.slice(0,10)}:{})};}
 }
 assets['/collection-status.json'].body=JSON.stringify(collection,null,2)+'\n';
 const timeline=buildTimeline(entries);
 assets['/timeline-data.json']={body:JSON.stringify(timeline)};
 const previousTracking=JSON.parse(assets['/tracking-data.json']?.body??'{}');
 const thirdParty=loadThirdPartyHoldings(root,previousTracking.thirdPartyHoldings);
 if(thirdParty.rejected.length)console.warn('Third-party backup evidence excluded: '+JSON.stringify(thirdParty.rejected));
 assets['/tracking-data.json']={body:JSON.stringify({snapshots,collection,thirdPartyHoldings:thirdParty.holdings})};
 const returns=JSON.parse(assets['/return-data.json'].body);returns.funds={};
 for(const {path,snapshot:s} of entries){const nav=s.observation?.netAssetsTwd/s.fundUnits;if(Number.isFinite(nav)&&nav>0)(returns.funds[s.fundSymbol]??=[]).push({date:s.asOf,nav,path,sourceUrl:s.sourceUrl});}
 for(const series of Object.values(returns.funds))series.sort((a,b)=>a.date.localeCompare(b.date));
 assets['/return-data.json'].body=JSON.stringify(returns);
 const status=buildUpdateStatus(snapshots,timeline,collection,JSON.parse(assets['/collection-checks.json'].body),assets);
 assets['/update-status.json']={body:JSON.stringify(status)};
 return {assets,status};
}
export async function publishDailyData(root,report,base,{scheduled=false,historyOnly=false,fetcher=fetch}={}){
 const privateJwk=JSON.parse(readFileSync(join(root,'state/private-key.json'),'utf8'));
 const {assets,status}=await prepareDailyAssets(root,report,{scheduled,historyOnly});
 const prior=new Map(base.files.map(f=>[f.path,f.sha256])),files=[];
 for(const [path,asset] of Object.entries(assets).sort(([a],[b])=>a.localeCompare(b))){
  const sha256=await collectorHash(asset.body);files.push({path,sha256});
  // First publication archives the baseline too, so later code releases cannot
  // remove its bytes. Subsequent runs upload only changed objects.
  if(!base.runId||prior.get(path)!==sha256)await signedCollectorRequest('/api/collector/stage',{path,body:asset.body,sha256},privateJwk,{fetcher});
 }
 const commit={baseContentId:base.contentId,runId:report.runId,files};
 let result;
 try{result=await signedCollectorRequest('/api/collector/commit',commit,privateJwk,{fetcher});}
 catch(error){
  // Only reconcile an uncertain response; never overwrite a concurrent writer.
  const current=JSON.parse(await getCollectorJson('/api/collector/current',fetcher));
  if(current.runId!==report.runId||current.contentId!==status.contentId)throw error;
  result={committed:true,contentId:current.contentId};
 }
 if(!result.committed||result.contentId!==status.contentId)throw Error('Publication receipt mismatch');
 for(let i=0;i<files.length;i+=4)await Promise.all(files.slice(i,i+4).map(async f=>{const body=await getCollectorJson(f.path+'?verify='+status.contentId,fetcher);if(await collectorHash(body)!==f.sha256)throw Error('Online content differs: '+f.path);}));
 mkdirSync(join(root,'state'),{recursive:true});
 const proof={verified:true,contentId:status.contentId,fileCount:files.length,checkedAt:new Date().toISOString(),runId:report.runId};
 writeFileSync(join(root,'state/last-verified.json.tmp'),JSON.stringify(proof,null,2));renameSync(join(root,'state/last-verified.json.tmp'),join(root,'state/last-verified.json'));
 // Archive the exact verified bytes, including derived feeds that are not written
 // back to web/. An archive problem must not mislabel a successful publication.
 const auditArchive=archiveVerifiedPublication(root,{status:'verified',...proof},{files,assets});
 if(auditArchive.status==='failed')console.warn('Host deadline evidence archive failed: '+auditArchive.error);
 return {...proof,auditArchive:{status:auditArchive.status,receiptPath:auditArchive.receiptPath??null}};
}
