import {validateMarketAppend} from './market-validation.mjs';
import {validateCollected} from './collected-validation.mjs';
import {validateOverseasData} from '../web/overseas-market.js';
import {validateReviewedActions,validateReviewedActionsAppend} from './reviewed-actions-validation.mjs';
import {validateThirdPartyHoldings,validateThirdPartyHoldingsAppend} from '../web/third-party-data.js';

export const COLLECTOR_PREFIX='collector/v1/';
export const COLLECTOR_MUTABLE=new Set(['/market-data.json','/catalog.json','/timeline-data.json','/tracking-data.json','/return-data.json','/collection-status.json','/collection-checks.json','/update-status.json','/domestic-actions-reviewed.json']);
export const COLLECTOR_FUNDS=['00981A','00405A','00982A','00403A','00988A','00990A'];
export const collectorSnapshotPath=p=>/^\/collected-\d{4,6}[A-Z]?-\d{4}-\d{2}-\d{2}\.json$/.test(p);
export const collectorHash=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(x=>x.toString(16).padStart(2,'0')).join('');
export function collectorResponse(value,status=200){return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
function collectorError(message,status=422){throw Object.assign(new Error(message),{status});}
function collectorFileMap(files){
 if(!Array.isArray(files)||files.length<1||files.length>10000)collectorError('Invalid file manifest');
 const map={};for(const f of files){if(!/^\/[a-zA-Z0-9-]+\.json$/.test(f.path)||!/^[a-f0-9]{64}$/.test(f.sha256)||Object.hasOwn(map,f.path))collectorError('Invalid file entry');map[f.path]=f.sha256;}return map;
}
export async function collectorBaseline(assets){
 const status=JSON.parse(assets['/update-status.json'].body);
 return {schemaVersion:1,contentId:status.contentId,files:[...status.files,{path:'/update-status.json',sha256:await collectorHash(assets['/update-status.json'].body)}]};
}
export async function collectorCurrent(env,assets){
 const object=await env.BUCKET.get(COLLECTOR_PREFIX+'current.json');
 return {state:object?JSON.parse(await object.text()):await collectorBaseline(assets),etag:object?.etag??null};
}
async function collectorReadAsset(path,hash,env,assets){
 if(assets[path]&&await collectorHash(assets[path].body)===hash)return assets[path].body;
 const obj=await env.BUCKET.get(COLLECTOR_PREFIX+'blobs/'+hash+'.json');
 if(!obj)collectorError('Missing staged data',409);
 const body=await obj.text();if(await collectorHash(body)!==hash)collectorError('Stored data integrity error',503);return body;
}
async function collectorReadBody(request){
 const limit=12*1024*1024;
 if(Number(request.headers.get('content-length'))>limit)collectorError('Request too large',413);
 const reader=request.body?.getReader();if(!reader)collectorError('Missing body');
 const chunks=[];let n=0;try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>limit){await reader.cancel();collectorError('Request too large',413);}chunks.push(value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(n);let at=0;for(const c of chunks){bytes.set(c,at);at+=c.length;}return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
export async function decodeCollectorStageBody(input,{maxBytes=24*1024*1024}={}){
 if(typeof input.body!=='string')collectorError('Invalid staged body');
 if(input.bodyEncoding===undefined){
  if(new TextEncoder().encode(input.body).byteLength>maxBytes)collectorError('Staged file too large',413);
  return input.body;
 }
 if(input.bodyEncoding!=='gzip-base64'||!input.body.length||input.body.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(input.body))collectorError('Invalid staged encoding');
 let reader;
 try{
  const compressed=Uint8Array.from(atob(input.body),c=>c.charCodeAt(0));
  reader=new Response(compressed).body.pipeThrough(new DecompressionStream('gzip')).getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true}),parts=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel();collectorError('Staged file too large',413);}parts.push(decoder.decode(value,{stream:true}));}
  parts.push(decoder.decode());return parts.join('');
 }catch(error){if(error.status)throw error;collectorError('Invalid compressed staged body');}
 finally{reader?.releaseLock();}
}
export async function collectorAuthenticate(request,raw,publicJwk,now=Date.now()){
 const stamp=request.headers.get('x-collector-time'),signature=request.headers.get('x-collector-signature');
 if(!/^\d{13}$/.test(stamp??'')||Math.abs(now-Number(stamp))>300000||!/^[A-Za-z0-9+/]{86}==$/.test(signature??''))collectorError('Invalid or expired signature',401);
 let key;try{const jwk=JSON.parse(publicJwk);if(jwk.d||jwk.kty!=='EC'||jwk.crv!=='P-256')throw Error();key=await crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);}catch{collectorError('Collector key not configured correctly',503);}
 const message=request.method+'\n'+new URL(request.url).pathname+'\n'+stamp+'\n'+await collectorHash(raw);
 const sig=Uint8Array.from(atob(signature),c=>c.charCodeAt(0));
 if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,new TextEncoder().encode(message)))collectorError('Signature rejected',401);
}
export async function handleCollector(request,env,assets){
 const path=new URL(request.url).pathname;
 if(!env.COLLECTOR_PUBLIC_JWK)return collectorResponse({error:'COLLECTOR_NOT_PAIRED'},503);
 if(!env.BUCKET)return collectorResponse({error:'STORAGE_UNAVAILABLE'},503);
 try{
  if(path==='/api/collector/current'&&request.method==='GET')return collectorResponse((await collectorCurrent(env,assets)).state);
  if(request.method!=='POST')return collectorResponse({error:'METHOD_NOT_ALLOWED'},405);
  if(!(request.headers.get('content-type')??'').startsWith('application/json'))return collectorResponse({error:'JSON_REQUIRED'},415);
  const keyId=request.headers.get('x-collector-key')??'host';
  const publicJwk=keyId==='cloud'?env.COLLECTOR_CLOUD_PUBLIC_JWK:keyId==='host'?env.COLLECTOR_PUBLIC_JWK:null;
  if(!publicJwk)return collectorResponse({error:'COLLECTOR_KEY_NOT_CONFIGURED'},401);
  const raw=await collectorReadBody(request);await collectorAuthenticate(request,raw,publicJwk);
  const input=JSON.parse(raw);
  if(path==='/api/collector/overseas'){
   const data=validateOverseasData(input.data);
   if(Date.parse(data.generatedAt)>Date.now()+60000)collectorError('Future overseas capture');
   const key=COLLECTOR_PREFIX+'overseas-current.json',prior=await env.BUCKET.get(key);
   if(prior&&Date.parse(JSON.parse(await prior.text()).generatedAt)>Date.parse(data.generatedAt))collectorError('Newer overseas capture already published',409);
   const body=JSON.stringify(data),sha256=await collectorHash(body);
   const result=await env.BUCKET.put(key,body,{onlyIf:prior?{etagMatches:prior.etag}:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/json'}});
   if(!result)collectorError('Concurrent overseas publication',409);
   return collectorResponse({committed:true,sha256,generatedAt:data.generatedAt});
  }
  if(path==='/api/collector/stage'){
   const {path:p,sha256:hash}=input,body=await decodeCollectorStageBody(input);
   if(typeof body!=='string'||!/^\/[a-zA-Z0-9-]+\.json$/.test(p??'')||await collectorHash(body)!==hash)collectorError('Invalid staged file');
   const value=JSON.parse(body);
   if(collectorSnapshotPath(p)){
    const s=validateCollected(value);if(p!=='/collected-'+s.fundSymbol+'-'+s.asOf+'.json')collectorError('Snapshot path mismatch');
   }else if(p==='/domestic-actions-reviewed.json'){
    validateReviewedActions(value);
   }else if(p==='/tracking-data.json'){
    validateThirdPartyHoldings(value.thirdPartyHoldings);
   }else if(!COLLECTOR_MUTABLE.has(p)){
    if(!assets[p]||await collectorHash(assets[p].body)!==hash)collectorError('Read-only asset',403);
   }
   const existing=await env.BUCKET.get(COLLECTOR_PREFIX+'blobs/'+hash+'.json');
   if(existing){if(await collectorHash(await existing.text())!==hash)collectorError('Stored data integrity error',503);}
   else await env.BUCKET.put(COLLECTOR_PREFIX+'blobs/'+hash+'.json',body,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/json'}});
   return collectorResponse({staged:true,sha256:hash});
  }
  if(path!=='/api/collector/commit')return collectorResponse({error:'NOT_FOUND'},404);
  const {state,etag}=await collectorCurrent(env,assets),before=collectorFileMap(state.files),next=collectorFileMap(input.files);
  if(!/^[a-zA-Z0-9-]{1,100}$/.test(input.runId??''))collectorError('Invalid run ID');
  // Safe retry after a lost successful response.
  if(state.runId===input.runId&&JSON.stringify(state.files)===JSON.stringify(input.files))return collectorResponse({committed:true,contentId:state.contentId,replayed:true});
  if(input.baseContentId!==state.contentId)collectorError('Another update was published; resync before retrying',409);
  for(const [p,hash] of Object.entries(before)){
   if(!Object.hasOwn(next,p))collectorError('Cannot remove existing data',409);
   if(!COLLECTOR_MUTABLE.has(p)&&next[p]!==hash)collectorError('Immutable source history conflict',409);
  }
  // This feed was originally a build-time asset. Its first runtime publication
  // must extend that embedded baseline, not create an arbitrary new document.
  for(const p of Object.keys(next))if(!before[p]&&!collectorSnapshotPath(p)&&!(p==='/domestic-actions-reviewed.json'&&assets[p]))collectorError('Unexpected asset',403);
  const reads=new Map();
  const rawRead=(p,hash=next[p])=>{const key=p+'|'+hash;if(!reads.has(key))reads.set(key,collectorReadAsset(p,hash,env,assets));return reads.get(key);};
  const read=async p=>JSON.parse(await rawRead(p));
  // Bound live work to changed files. All previous content stays immutable.
  const changed=Object.entries(next).filter(([p,hash])=>before[p]!==hash);
  for(let i=0;i<changed.length;i+=4)await Promise.all(changed.slice(i,i+4).map(([p,hash])=>rawRead(p,hash)));
  if(before['/market-data.json']!==next['/market-data.json'])validateMarketAppend(JSON.parse(await collectorReadAsset('/market-data.json',before['/market-data.json'],env,assets)),await read('/market-data.json'));
  if(next['/domestic-actions-reviewed.json']&&before['/domestic-actions-reviewed.json']!==next['/domestic-actions-reviewed.json']){
   const p='/domestic-actions-reviewed.json';
   const prior=before[p]?await collectorReadAsset(p,before[p],env,assets):assets[p].body;
   validateReviewedActionsAppend(JSON.parse(prior),await read(p));
  }
  const catalog=await read('/catalog.json'),oldCatalog=JSON.parse(await collectorReadAsset('/catalog.json',before['/catalog.json'],env,assets));
  if(catalog.schemaVersion!==1||!Array.isArray(catalog.snapshots))collectorError('Invalid catalog');
  const paths=catalog.snapshots.map(e=>e.path);if(new Set(paths).size!==paths.length)collectorError('Duplicate catalog path');
  for(const e of oldCatalog.snapshots)if(!paths.includes(e.path))collectorError('Cannot remove catalog history',409);
  for(const p of Object.keys(next).filter(collectorSnapshotPath))if(!paths.includes(p))collectorError('Unregistered snapshot');
  const tracking=await read('/tracking-data.json'),oldTracking=JSON.parse(await collectorReadAsset('/tracking-data.json',before['/tracking-data.json'],env,assets));
  validateThirdPartyHoldingsAppend(oldTracking.thirdPartyHoldings,tracking.thirdPartyHoldings);
  const metadata=new Map(oldTracking.snapshots.map(s=>[s.path,s]));
  for(const p of paths){
   if(!next[p])collectorError('Catalog asset missing');
   if(!metadata.has(p)){
    if(!collectorSnapshotPath(p))collectorError('Unreviewed snapshot path');
    const s=validateCollected(await read(p));metadata.set(p,{path:p,fundSymbol:s.fundSymbol,asOf:s.asOf,rowCount:s.rowCount,sourceUrl:s.sourceUrl,sha256:next[p]});
   }
  }
  const snapshots=[...metadata.values()].sort((a,b)=>a.fundSymbol.localeCompare(b.fundSymbol)||a.asOf.localeCompare(b.asOf));
  if(new Set(snapshots.map(s=>s.fundSymbol+'|'+s.asOf)).size!==snapshots.length)collectorError('Duplicate source baseline');
  if(JSON.stringify(snapshots)!==JSON.stringify(tracking.snapshots))collectorError('Tracking metadata mismatch');
  const checks=await read('/collection-checks.json'),oldChecks=JSON.parse(await collectorReadAsset('/collection-checks.json',before['/collection-checks.json'],env,assets));
  const activeFunds=[...COLLECTOR_FUNDS,...(['00400A','00980A','00985A','00999A','00415A','00992A','00993A','00984A','00995A','00987A','00410A','00408A','00994A','00407A','00996A','00991A','00406A'].filter(s=>checks.funds?.[s]||oldChecks.funds?.[s]||snapshots.some(x=>x.fundSymbol===s)))];
  if(Object.keys(checks.funds??{}).some(s=>!activeFunds.includes(s)))collectorError('Unreviewed fund checks');
  for(const symbol of activeFunds){
   const row=checks.funds?.[symbol],old=oldChecks.funds?.[symbol];
   if(!row||!['acquired','no_new_data','failed','not_available'].includes(row.outcome)||!Number.isFinite(Date.parse(row.checkedAt))||Date.parse(row.checkedAt)>Date.now()+60000||Date.parse(row.checkedAt)<Date.parse(old?.checkedAt??0)||typeof row.reason!=='string'||row.reason.length>1000)collectorError('Invalid source checks');
  }
  const status=await read('/update-status.json');
  if(status.actionsCoverage!=null){
   if(!next['/domestic-actions-reviewed.json'])collectorError('Action coverage requires a published data file');
   const actions=validateReviewedActions(await read('/domestic-actions-reviewed.json'));
   if(JSON.stringify(status.actionsCoverage)!==JSON.stringify({from:actions.from,through:actions.through,reviewedOn:actions.reviewedOn,recordCount:actions.records.length}))collectorError('Action coverage does not match published data');
  }
  const files=input.files.filter(f=>f.path!=='/update-status.json').sort((a,b)=>a.path.localeCompare(b.path));
  if(JSON.stringify(status.files)!==JSON.stringify(files)||await collectorHash(JSON.stringify({funds:status.funds,files}))!==status.contentId)collectorError('Publication fingerprint mismatch');
  if(status.funds.length!==activeFunds.length)collectorError('Fund status missing');
  for(const symbol of activeFunds){const saved=snapshots.filter(s=>s.fundSymbol===symbol),row=status.funds.find(f=>f.fundSymbol===symbol);if(!row||row.snapshotCount!==saved.length||row.latestSavedAsOf!==(saved.at(-1)?.asOf??null)||row.lastCheckedAt!==checks.funds[symbol].checkedAt||row.acquisition!==checks.funds[symbol].outcome)collectorError('Fund status mismatch');}
  const nextState={schemaVersion:1,contentId:status.contentId,runId:input.runId,publishedAt:new Date().toISOString(),files:input.files};
  const serialized=JSON.stringify(nextState);
  // Audit versions are immutable; only this tiny pointer changes visibility.
  await env.BUCKET.put(COLLECTOR_PREFIX+'revisions/'+status.contentId+'.json',serialized,{onlyIf:{etagDoesNotMatch:'*'}});
  const put=await env.BUCKET.put(COLLECTOR_PREFIX+'current.json',serialized,{onlyIf:etag?{etagMatches:etag}:{etagDoesNotMatch:'*'}});
  if(!put)collectorError('Concurrent publication; prior data preserved',409);
  return collectorResponse({committed:true,contentId:status.contentId});
 }catch(error){return collectorResponse({error:error.status?error.message:'Collector operation failed; existing published data retained'},error.status??503);}
}
export async function collectorPublicAsset(request,env,assets){
 const path=new URL(request.url).pathname;
 if(!env.COLLECTOR_PUBLIC_JWK||!path.endsWith('.json'))return null;
 try{
  if(path==='/overseas-market-data.json'){
   const object=await env.BUCKET.get(COLLECTOR_PREFIX+'overseas-current.json');
   if(object)return new Response(request.method==='HEAD'?null:await object.text(),{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
   return null;
  }
  const {state}=await collectorCurrent(env,assets),entry=state.files.find(f=>f.path===path);
  if(!entry)return null;
  const body=await collectorReadAsset(path,entry.sha256,env,assets);
  return new Response(request.method==='HEAD'?null:body,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','ETag':'"'+entry.sha256+'"','X-Content-Type-Options':'nosniff'}});
 }catch{return collectorResponse({error:'PUBLISHED_DATA_UNAVAILABLE'},503);}
}
