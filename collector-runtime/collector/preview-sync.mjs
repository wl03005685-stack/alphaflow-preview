import {spawnSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
export function recordPreviewRequest(root,report){
 try{
  if(!/^[\w-]{1,100}$/.test(report.runId??'')||report.publication?.verified!==true)return {status:'skipped'};
  const dir=join(root,'state/host-audit/preview-requests');mkdirSync(dir,{recursive:true});
  const file=join(dir,report.runId+'.json'),raw=JSON.stringify({runId:report.runId,publication:report.publication,previewSync:report.previewSync},null,2);
  writeFileSync(file,raw,{flag:'wx'});return {status:'recorded'};
 }catch(error){return {status:error.code==='EEXIST'?'already_recorded':'failed'};}
}
export function dispatchPreview(report,{run=spawnSync,now=()=>new Date().toISOString()}={}){
 if(report.publication?.status!=='verified'||report.publication?.verified!==true||report.publication.runId!==report.runId)return {status:'skipped',reason:'publication_not_verified'};
 try{
  const result=run('gh',['workflow','run','--repo','wl03005685-stack/alphaflow-preview','Publish AlphaFlow preview'],{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']});
  return {status:result.status===0&&!result.error?'requested':'failed',checkedAt:now(),publicationRunId:report.runId,...(result.status===0&&!result.error?{}:{reason:'workflow_dispatch_failed'})};
 }catch{return {status:'failed',reason:'workflow_dispatch_failed',checkedAt:now()};}
}
