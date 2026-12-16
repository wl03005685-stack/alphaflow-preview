import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const SITE='https://alphaflow-observation-lab.wl03005685.chatgpt.site';
const FRIEND='https://wl03005685-stack.github.io/alphaflow-preview';
const REPO='wl03005685-stack/alphaflow-preview';
const REQUIRED=['/catalog.json','/tracking-data.json','/market-data.json','/domestic-actions-reviewed.json','/collection-checks.json','/update-status.json'];
const HASH=/^[a-f0-9]{64}$/;
const digest=body=>createHash('sha256').update(body).digest('hex');
const stamp=now=>{const d=new Date(typeof now==='function'?now():now??Date.now());if(!Number.isFinite(d.getTime()))throw Error('Invalid evidence time');return d.toISOString();};
const json=body=>JSON.parse(Buffer.isBuffer(body)?body.toString('utf8'):body);
const safePath=p=>typeof p==='string'&&/^\/[a-zA-Z0-9-]+\.json$/.test(p);
const save=(file,body)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body,null,2)+'\n',{flag:'wx'});};
const readJson=file=>json(fs.readFileSync(file));
const runName=runId=>{if(typeof runId!=='string'||!/^\w[\w-]{0,99}$/.test(runId))throw Error('Unsafe publication run ID');return runId;};

function manifestFiles(files){
 if(!Array.isArray(files)||files.length===0||files.length>10000)throw Error('Invalid file manifest');
 const seen=new Set();return files.map(f=>{if(!safePath(f?.path)||!HASH.test(f.sha256??'')||seen.has(f.path))throw Error('Invalid manifest entry');seen.add(f.path);return {path:f.path,sha256:f.sha256};}).sort((a,b)=>a.path.localeCompare(b.path));
}
function verifyPublicationFiles(proof,files,bodies){
 if(proof?.verified!==true||proof.status==='failed'||!HASH.test(proof.contentId??''))throw Error('Publication is not verified');
 runName(proof.runId);
 if(proof.fileCount!==undefined&&proof.fileCount!==files.length)throw Error('Publication file count differs');
 for(const f of files){if(!Object.hasOwn(bodies,f.path)||digest(bodies[f.path])!==f.sha256)throw Error('Publication bytes differ: '+f.path);json(bodies[f.path]);}
 verifyStatus(proof,files,bodies['/update-status.json']);
}
function verifyStatus(proof,files,body){
 const status=body&&json(body);
 if(status&&status.contentId!==proof.contentId)throw Error('Publication fingerprint differs');
 if(status?.files){
  const published=files.filter(f=>f.path!=='/update-status.json');
  if(JSON.stringify(manifestFiles(status.files))!==JSON.stringify(published))throw Error('Status manifest differs');
  if(Array.isArray(status.funds)&&digest(JSON.stringify({funds:status.funds,files:status.files}))!==proof.contentId)throw Error('Status fingerprint is invalid');
 }
}

/** Called only after online publication verification. A journal failure is isolated
 * from publishing: this function always returns a result rather than throwing. */
export function archiveVerifiedPublication(root,proof,{files,assets,now}={}){
 try{
  const capturedAt=stamp(now),verifiedAt=proof?.completedAt??proof?.checkedAt;
  if(!Number.isFinite(Date.parse(verifiedAt))||Date.parse(verifiedAt)>Date.parse(capturedAt))throw Error('Invalid publication verification time');
  const web=path.join(root,'web'),bodies={};
  files??=fs.readdirSync(web).filter(f=>f.endsWith('.json')).map(name=>{const p='/'+name,body=fs.readFileSync(path.join(web,name));bodies[p]=body;return {path:p,sha256:digest(body)};});
  files=manifestFiles(files);
  for(const f of files)if(!Object.hasOwn(bodies,f.path))bodies[f.path]=assets&&Object.hasOwn(assets,f.path)?Buffer.from(assets[f.path].body):fs.readFileSync(path.join(web,f.path.slice(1)));
  verifyPublicationFiles(proof,files,bodies);
  const receiptPath=path.join(root,'state/publication-journal',runName(proof.runId)+'.json');
  if(fs.existsSync(receiptPath)){
   const receipt=readJson(receiptPath);
   if(receipt.contentId!==proof.contentId||receipt.runId!==proof.runId||JSON.stringify(receipt.files)!==JSON.stringify(files))throw Error('Immutable publication receipt conflicts');
   loadReceiptData(root,receipt);
   return {status:'replayed',receipt,receiptPath};
  }
  for(const f of files){
   const blob=path.join(root,'state/host-audit/blobs',f.sha256+'.json');
   if(fs.existsSync(blob)){if(digest(fs.readFileSync(blob))!==f.sha256)throw Error('Archived blob is corrupt');}
   else{try{save(blob,bodies[f.path]);}catch(error){if(error.code!=='EEXIST'||digest(fs.readFileSync(blob))!==f.sha256)throw error;}}
  }
  const receipt={schemaVersion:1,kind:proof.kind??'publication_hook',runId:proof.runId,contentId:proof.contentId,verifiedAt:new Date(verifiedAt).toISOString(),capturedAt,proof:{...proof},verificationScope:'complete_publication_manifest',files};
  save(receiptPath,receipt);
  return {status:'archived',receipt,receiptPath};
 }catch(error){return {status:'failed',error:String(error.message)};}
}

function assessmentData(bodies){
 const get=p=>Object.hasOwn(bodies,p)?json(bodies[p]):null;
 const tracking=get('/tracking-data.json'),catalog=get('/catalog.json');
 const paths=Array.isArray(catalog?.snapshots)?catalog.snapshots.map(s=>s.path):tracking?.snapshots?.map(s=>s.path)??[];
 const snapshots=paths.filter(p=>Object.hasOwn(bodies,p)).map(get);
 return {tracking,snapshots,market:get('/market-data.json'),actions:get('/domestic-actions-reviewed.json'),checks:get('/collection-checks.json')};
}

export function loadReceiptData(root,receipt){
 if(receipt?.verificationScope!=='complete_publication_manifest'||!Number.isFinite(Date.parse(receipt.verifiedAt))||new Date(proofTime(receipt.proof)).toISOString()!==receipt.verifiedAt||!Number.isFinite(Date.parse(receipt.capturedAt))||Date.parse(receipt.capturedAt)<Date.parse(receipt.verifiedAt))throw Error('Receipt verification time or scope differs');
 const files=manifestFiles(receipt?.files),bodies={};
 for(const f of files){const body=fs.readFileSync(path.join(root,'state/host-audit/blobs',f.sha256+'.json'));if(digest(body)!==f.sha256)throw Error('Receipt blob hash differs: '+f.path);bodies[f.path]=body;}
 verifyPublicationFiles(receipt.proof,files,bodies);
 if(receipt.contentId!==receipt.proof.contentId||receipt.runId!==receipt.proof.runId)throw Error('Receipt identity differs');
 return {...assessmentData(bodies),publication:{...receipt.proof,status:'verified',verified:true,completedAt:receipt.verifiedAt},preview:receipt.preview??null,evidenceVerified:true,capturedAt:receipt.capturedAt};
}

function objectsInLog(text){
 const clean=text.replace(/^\d{4}-\d\d-\d\dT\S+\s?/gm,'');
 const values=[];
 for(const match of clean.matchAll(/(?:^|\n)\s*(\{)/g)){
  const start=match.index+match[0].lastIndexOf('{');let depth=0,quoted=false,escaped=false;
  for(let i=start;i<clean.length;i++){
   const c=clean[i];if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;}
   else if(c==='"')quoted=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0){try{values.push(JSON.parse(clean.slice(start,i+1)));}catch{}break;}
  }
 }
 return values;
}
async function gh(run,args){
 const r=await run('gh',args,{encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']});
 if(r?.error||r?.status!==0)throw Error('GitHub read unavailable');return String(r.stdout??'');
}
function reportObjects(text){return objectsInLog(text).filter(o=>o?.runId&&o?.publication);}
function proofTime(publication){return publication?.completedAt??publication?.checkedAt??publication?.verifiedAt;}
function savedPreviewRequest(root,publication){
 const candidates=[publication?.request,publication?.previewSync].filter(Boolean);
 const accept=file=>{try{const r=readJson(file);if(r.runId===publication?.runId&&r.publication?.contentId===publication?.contentId&&r.previewSync)candidates.push(r.previewSync);}catch{}};
 accept(path.join(root,'state/last-run.json'));
 for(const dir of [path.join(root,'state/host-audit/preview-requests'),path.join(root,'state')])try{for(const name of fs.readdirSync(dir))if(dir.endsWith('preview-requests')?/^[\w-]+\.json$/.test(name):/^recovery-preview-[\w-]+\.json$/.test(name))accept(path.join(dir,name));}catch{}
 return candidates.sort((a,b)=>Number(b.status==='requested')-Number(a.status==='requested')||String(b.checkedAt??'').localeCompare(String(a.checkedAt??'')))[0]??null;
}

/** Read-only GitHub observation. No dispatch or rerun command is used. */
export async function inspectPreview(publication,{run=spawnSync,now,directory,root=process.cwd()}={}){
 const checkedAt=stamp(now),request=savedPreviewRequest(root,publication);
 const requestTime=Date.parse(request?.checkedAt),requestVerified=request?.status==='requested'&&request.publicationRunId===publication?.runId&&Number.isFinite(requestTime)&&publication?.verified===true;
 const outputDirectory=directory?path.join(path.resolve(directory),'preview-'+checkedAt.replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8)):null;
 const output=(name,value)=>{if(outputDirectory)save(path.join(outputDirectory,name),value);};
 const empty={status:'unverified',conclusion:null,sourceContentId:null,completedAt:null,request,sameContent:false,active:false,checkedAt};
 let runs;
 try{
  const raw=await gh(run,['run','list','--repo',REPO,'--limit','12','--json','databaseId,createdAt,updatedAt,status,conclusion,event,url']);output('run-list.json',raw);runs=json(raw);
  if(!Array.isArray(runs))throw Error('Invalid GitHub run list');runs=runs.slice(0,12);
 }catch(error){return {...empty,active:true,reason:error.message};}
 const active=runs.some(r=>['queued','in_progress','waiting','pending','requested'].includes(r.status));
 const evidence=[],errors=[];let best=null;
 for(const item of runs){
  if(item.status!=='completed'||!Number.isSafeInteger(item.databaseId))continue;
  if(!requestVerified||item.event&&item.event!=='workflow_dispatch'||!Number.isFinite(Date.parse(item.createdAt))||Date.parse(item.createdAt)<requestTime-5000||Date.parse(item.createdAt)>requestTime+600000)continue;
  if(Number.isFinite(Date.parse(proofTime(publication)))&&Date.parse(item.createdAt)<Math.floor(Date.parse(proofTime(publication))/1000)*1000)continue;
  try{
   const raw=await gh(run,['run','view',String(item.databaseId),'--repo',REPO,'--json','jobs,status,conclusion,createdAt,updatedAt,url,event']);output('run-'+item.databaseId+'.json',raw);const detail=json(raw);
   if((item.event??detail.event)!=='workflow_dispatch')continue;
   for(const job of (Array.isArray(detail.jobs)?detail.jobs:[]).slice(0,3)){
    if(!Number.isSafeInteger(job.databaseId)||job.status&&job.status!=='completed')continue;
    const log=await gh(run,['api',`repos/${REPO}/actions/jobs/${job.databaseId}/logs`]);output('job-'+job.databaseId+'.log',log);
    const ids=[...new Set(objectsInLog(log).map(o=>o.sourceContentId).filter(id=>HASH.test(id??'')))];
    const row={runId:item.databaseId,jobId:job.databaseId,url:item.url??detail.url,conclusion:job.conclusion??detail.conclusion,completedAt:job.completedAt??null,sourceContentIds:ids,logSha256:digest(log),deploymentAttempts:(log.match(/##\[group\]Run actions\/deploy-pages@v4/g)??[]).length};evidence.push(row);
    const completed=Date.parse(row.completedAt),afterPublication=!Number.isFinite(Date.parse(proofTime(publication)))||completed>=Date.parse(proofTime(publication));
    if(ids.length!==1||ids[0]!==publication?.contentId||!Number.isFinite(completed)||completed>Date.parse(checkedAt)||completed<requestTime-5000||!afterPublication)continue;
    const candidate={...empty,status:row.conclusion==='success'?'verified':'observed_failure',...row,sourceContentId:ids[0],sameContent:true,active};
    if(!best||candidate.conclusion==='success'&&best.conclusion!=='success'||candidate.conclusion===best.conclusion&&completed>Date.parse(best.completedAt))best=candidate;
   }
  }catch(error){errors.push({runId:item.databaseId,reason:error.message});}
 }
 const result={...(best??empty),active,evidence,errors,directory:outputDirectory,...(!requestVerified?{reason:'preview_request_unverified'}:{})};output('preview-result.json',result);return result;
}

function localEvidence(root,directory,issues){
 const reports=[];let lastRun=null;
 for(const name of ['last-run.json','task-status.json','last-verified.json']){
  try{const raw=fs.readFileSync(path.join(root,'state',name));save(path.join(directory,'host',name),raw);if(name==='last-run.json'){lastRun=json(raw);reports.push(lastRun);}else if(name==='last-verified.json'){const proof=json(raw);reports.push({runId:proof.runId,publication:proof});}}
  catch(error){issues.push({stage:'host',path:name,status:'unverified',reason:error.code??error.message});}
 }
 try{
  const logs=fs.readdirSync(path.join(root,'state')).filter(n=>/^host-[\w-]+\.log$/.test(n)).sort().slice(-2);
  for(const name of logs){const raw=fs.readFileSync(path.join(root,'state',name));save(path.join(directory,'host',name),raw);reports.push(...reportObjects(raw.toString('utf8')));}
 }catch(error){issues.push({stage:'host_logs',status:'unverified',reason:error.code??error.message});}
 for(const kind of ['preview-requests','recovery']){
  const dir=path.join(root,'state/host-audit',kind);
  try{for(const name of fs.readdirSync(dir).sort().slice(-24)){
   const file=kind==='recovery'?path.join(dir,name,'report.json'):path.join(dir,name);
   try{if(!fs.statSync(file).isFile())continue;const raw=fs.readFileSync(file);save(path.join(directory,'host',kind,name+(kind==='recovery'?'-report.json':'')),raw);reports.push(json(raw));}catch{}
  }}catch{}
 }
 try{for(const name of fs.readdirSync(path.join(root,'state')).filter(n=>/^recovery-preview-[\w-]+\.json$/.test(n)).sort().slice(-24)){const raw=fs.readFileSync(path.join(root,'state',name));save(path.join(directory,'host',name),raw);reports.push(json(raw));}}catch{}
 return {lastRun,reports};
}
function readReceipts(root,issues){
 const dir=path.join(root,'state/publication-journal');if(!fs.existsSync(dir))return [];
 const receipts=[];
 for(const name of fs.readdirSync(dir).filter(n=>/^[\w-]+\.json$/.test(n)))try{const receipt=readJson(path.join(dir,name));if(!Number.isFinite(Date.parse(receipt.verifiedAt))||!HASH.test(receipt.contentId??''))throw Error('Invalid receipt metadata');receipts.push(receipt);}catch(error){issues.push({stage:'receipt',path:name,status:'unverified',reason:error.message});}
 return receipts.sort((a,b)=>a.verifiedAt.localeCompare(b.verifiedAt)||a.runId.localeCompare(b.runId));
}

export async function captureHostEvidence(root,{now,fetcher=fetch,run=spawnSync}={}){
 root=path.resolve(root);
 const capturedAt=stamp(now),directory=path.join(root,'state/host-audit/attempts',capturedAt.replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8));
 fs.mkdirSync(directory,{recursive:true});
 const issues=[],host=localEvidence(root,directory,issues),bodies={},friendBodies={},attemptedFormal=new Set();let manifest=null,sync=null,stable=false,rechecked=false,legacyImport=null;
 const get=async(origin,p,label)=>{
  const url=origin+p+(p.includes('?')?'&':'?')+'audit='+encodeURIComponent(capturedAt);
  const r=await fetcher(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});
  const raw=await r.text();save(path.join(directory,label),raw);if(!r.ok)throw Error('HTTP '+r.status+' at '+p);return raw;
 };
 try{manifest=json(await get(SITE,'/api/collector/current','formal/current.json'));manifest.files=manifestFiles(manifest.files);if(!HASH.test(manifest.contentId??''))throw Error('Invalid live fingerprint');}
 catch(error){issues.push({stage:'formal_manifest',status:'unverified',reason:error.message});manifest=null;}
 const expected=new Map(manifest?.files.map(f=>[f.path,f.sha256])??[]);
 async function formalFile(p){
  if(Object.hasOwn(bodies,p)||attemptedFormal.has(p))return;
  attemptedFormal.add(p);
  if(!expected.has(p)){issues.push({stage:'formal',path:p,status:'unverified',reason:'not_in_manifest'});return;}
  try{const raw=await get(SITE,p,'formal'+p);if(digest(raw)!==expected.get(p))throw Error('Hash mismatch');json(raw);bodies[p]=raw;}
  catch(error){issues.push({stage:'formal',path:p,status:'unverified',reason:error.message});}
 }
 for(let i=0;i<REQUIRED.length;i+=4)await Promise.all(REQUIRED.slice(i,i+4).map(formalFile));
 const latest=new Map();
 try{for(const s of json(bodies['/tracking-data.json']).snapshots??[])if(safePath(s.path)&&typeof s.fundSymbol==='string'&&typeof s.asOf==='string'){const rows=latest.get(s.fundSymbol)??[];rows.push(s);latest.set(s.fundSymbol,rows);}}
 catch(error){issues.push({stage:'tracking',status:'unverified',reason:error.message});}
 const paths=[...latest.values()].flatMap(rows=>rows.sort((a,b)=>b.asOf.localeCompare(a.asOf)||a.path.localeCompare(b.path)).slice(0,2).map(s=>s.path));
 for(let i=0;i<paths.length;i+=4)await Promise.all(paths.slice(i,i+4).map(formalFile));
 try{sync=json(await get(FRIEND,'/sync-status.json','friend/sync-status.json'));}catch(error){issues.push({stage:'friend_sync',status:'unverified',reason:error.message});}
 const selected=[...new Set([...REQUIRED,...paths])];
 for(let i=0;i<selected.length;i+=4)await Promise.all(selected.slice(i,i+4).map(async p=>{
  if(!Object.hasOwn(bodies,p))return;
  try{const raw=await get(FRIEND,p,'friend'+p);if(digest(raw)!==expected.get(p))throw Error('Hash mismatch');json(raw);friendBodies[p]=raw;}
  catch(error){issues.push({stage:'friend',path:p,status:'unverified',reason:error.message});}
 }));
 let receipts=readReceipts(root,issues);
 const proof=[...host.reports.map(r=>r?.publication),...receipts.map(r=>r?.proof)].find(p=>p?.verified===true&&p.status!=='failed'&&p.contentId===manifest?.contentId&&p.runId===manifest?.runId&&Number.isFinite(Date.parse(proofTime(p)))&&Date.parse(proofTime(p))<=Date.parse(capturedAt));
 const proofMatches=Boolean(proof);
 if(manifest&&proofMatches&&!receipts.some(r=>r.runId===proof.runId)){
  const all={...bodies};
  for(const f of manifest.files)if(!Object.hasOwn(all,f.path))try{const raw=fs.readFileSync(path.join(root,'web',f.path.slice(1)));if(digest(raw)===f.sha256){json(raw);all[f.path]=raw;}}catch{}
  const missing=manifest.files.filter(f=>!Object.hasOwn(all,f.path));
  for(let i=0;i<missing.length;i+=4)await Promise.all(missing.slice(i,i+4).map(async f=>{await formalFile(f.path);if(Object.hasOwn(bodies,f.path))all[f.path]=bodies[f.path];}));
  if(manifest.files.every(f=>Object.hasOwn(all,f.path))){
   try{
    rechecked=true;const current=json(await get(SITE,'/api/collector/current','formal/current-after-legacy.json'));stable=current.contentId===manifest.contentId&&current.runId===manifest.runId&&JSON.stringify(manifestFiles(current.files))===JSON.stringify(manifest.files);
    if(stable)legacyImport=archiveVerifiedPublication(root,{...proof,kind:'legacy_import'},{files:manifest.files,assets:Object.fromEntries(Object.entries(all).map(([p,body])=>[p,{body}])),now:()=>capturedAt});
   }catch(error){issues.push({stage:'legacy_import',status:'unverified',reason:error.message});}
  }
  if(!legacyImport)legacyImport={status:'unverified',reason:'Complete stable publication bytes were not verified'};
  if(legacyImport.status==='failed')issues.push({stage:'legacy_import',status:'unverified',reason:legacyImport.error});
 }
 if(manifest&&!rechecked)try{rechecked=true;const current=json(await get(SITE,'/api/collector/current','formal/current-after.json'));stable=current.contentId===manifest.contentId&&current.runId===manifest.runId&&JSON.stringify(manifestFiles(current.files))===JSON.stringify(manifest.files);}catch(error){issues.push({stage:'formal_manifest_recheck',status:'unverified',reason:error.message});}
 if(manifest&&!stable)issues.push({stage:'formal_manifest_recheck',status:'unverified',reason:'Publication changed during capture'});
 const publication=proofMatches&&stable?{...proof,status:'verified',completedAt:proofTime(proof)}:{verified:false,status:'unverified',contentId:manifest?.contentId??null,runId:manifest?.runId??null,reason:'Live publication and host verification do not match'};
 const report=host.reports.find(r=>r.runId===publication.runId&&r.publication?.contentId===publication.contentId),request=report?.previewSync??null;
 let preview=await inspectPreview({...publication,request},{run,now:()=>capturedAt,directory:path.join(directory,'github'),root});
 const formalComplete=selected.every(p=>Object.hasOwn(bodies,p)),friendComplete=selected.every(p=>Object.hasOwn(friendBodies,p));
 preview={...preview,sameContent:preview.sameContent&&friendComplete&&sync?.sourceContentId===manifest?.contentId,publicSync:sync,selectedFilesVerified:friendComplete};
 let fingerprintVerified=false;try{if(manifest){verifyStatus({contentId:manifest.contentId},manifest.files,bodies['/update-status.json']);fingerprintVerified=Boolean(bodies['/update-status.json']);}}catch(error){issues.push({stage:'formal_fingerprint',status:'unverified',reason:error.message});}
 const current={...assessmentData(bodies),publication,preview,evidenceVerified:Boolean(manifest&&proofMatches&&stable&&formalComplete&&fingerprintVerified),capturedAt,verificationScope:'assessment_files_and_latest_two_snapshots_per_fund',selectedFiles:selected.map(p=>({path:p,sha256:expected.get(p)??null,formalVerified:Object.hasOwn(bodies,p),friendVerified:Object.hasOwn(friendBodies,p)}))};
 receipts=readReceipts(root,issues).map(receipt=>{const r=host.reports.find(x=>x.runId===receipt.runId&&x.publication?.contentId===receipt.contentId);return {...receipt,preview:receipt.contentId===publication.contentId?{...preview,request:r?.previewSync??preview.request}:receipt.preview??null};});
 const result={directory,capturedAt,current,receipts,legacyImport,issues};save(path.join(directory,'result.json'),result);
 const files=[];function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else files.push({path:path.relative(directory,p).replaceAll('\\','/'),sha256:digest(fs.readFileSync(p))});}}walk(directory);save(path.join(directory,'evidence-files.json'),files);
 return result;
}
