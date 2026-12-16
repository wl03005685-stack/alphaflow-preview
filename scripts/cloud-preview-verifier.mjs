import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const formal='https://alphaflow-observation-lab.wl03005685.chatgpt.site';
const friend='https://wl03005685-stack.github.io/alphaflow-preview';
const hash=body=>createHash('sha256').update(body).digest('hex');
const stable=x=>JSON.stringify(order(x));
function order(x){return Array.isArray(x)?x.map(order):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,order(x[k])])):x;}
function fileMap(files){if(!Array.isArray(files)||!files.length||files.length>10000)throw Error('Invalid verification manifest');const out=new Map();for(const row of files){if(!/^\/[A-Za-z0-9-]+\.json$/.test(row.path??'')||!/^[a-f0-9]{64}$/.test(row.sha256??'')||out.has(row.path))throw Error('Invalid verification file');out.set(row.path,row.sha256);}return out;}
export function archivedPublication(root,proof){
 const dir=join(root,'state/host-audit/blobs');
 for(const name of fs.readdirSync(dir)){
  if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
  const body=fs.readFileSync(join(dir,name),'utf8');
  if(!body.slice(0,200).includes(proof.contentId))continue;
  const value=JSON.parse(body);if(value.contentId!==proof.contentId||!Array.isArray(value.files))continue;
  if(hash(body)!==name.slice(0,-5))throw Error('Archived publication hash mismatch');
  const files=fileMap([...value.files,{path:'/update-status.json',sha256:name.slice(0,-5)}]);
  if(files.size!==proof.fileCount)throw Error('Archived publication file count mismatch');
  const tracking=fs.readFileSync(join(dir,files.get('/tracking-data.json')+'.json'),'utf8');
  if(hash(tracking)!==files.get('/tracking-data.json'))throw Error('Archived tracking hash mismatch');
  return {files,tracking:JSON.parse(tracking)};
 }
 throw Error('Verified publication archive is unavailable');
}
export async function verifyCloudPreview(report,{root,fetcher=fetch,validateAppend,now=Date.now}={}){
 const proof=report.publication;if(proof?.verified!==true||proof.status!=='verified'||proof.runId!==report.runId)throw Error('Original publication is not verified');
 const get=async(origin,path)=>{const r=await fetcher(origin+path+(path.includes('?')?'&':'?')+'verify='+now(),{cache:'no-store',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(20000),redirect:'manual'});if(!r.ok)throw Error('Verification HTTP '+r.status);const body=await r.text();return {body,value:JSON.parse(body)};};
 const synced=(await get(friend,'/sync-status.json')).value;
 if(synced.sourceContentId===proof.contentId&&Date.parse(synced.syncedAt)>=Date.parse(proof.checkedAt))return {status:'verified',verificationMode:'same_publication',sourceContentId:proof.contentId,syncedAt:synced.syncedAt,checkedAt:new Date(now()).toISOString()};
 const current=(await get(formal,'/api/collector/current')).value;
 if(!/^backup-refresh-/.test(current.runId??'')||synced.sourceContentId!==current.contentId||Date.parse(current.publishedAt)<Date.parse(proof.checkedAt)||Date.parse(synced.syncedAt)<Date.parse(current.publishedAt))return null;
 const original=archivedPublication(root,proof),next=fileMap(current.files);
 if(next.size!==original.files.size)return null;
 const allowed=new Set(['/tracking-data.json','/update-status.json']);
 for(const [path,sha] of original.files)if(!allowed.has(path)&&next.get(path)!==sha)return null;
 const tracking=await get(formal,'/tracking-data.json'),status=await get(formal,'/update-status.json');
 if(hash(tracking.body)!==next.get('/tracking-data.json')||hash(status.body)!==next.get('/update-status.json')||status.value.contentId!==current.contentId)throw Error('Newer publication hash mismatch');
 if(stable(tracking.value.snapshots)!==stable(original.tracking.snapshots)||stable(tracking.value.collection)!==stable(original.tracking.collection))return null;
 if(typeof validateAppend!=='function')throw Error('Backup append validation is required');validateAppend(original.tracking.thirdPartyHoldings,tracking.value.thirdPartyHoldings);
 // Never call this same-round completion: the newer approved backup contains
 // the exact official files, prices and check records from the requested run.
 return {status:'verified',verificationMode:'newer_backup_same_official_data',sourceContentId:current.contentId,originalContentId:proof.contentId,supersedingRunId:current.runId,unchangedOfficialFiles:next.size-2,syncedAt:synced.syncedAt,checkedAt:new Date(now()).toISOString()};
}
