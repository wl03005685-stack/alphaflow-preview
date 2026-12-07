import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const steps=['sync-public-ui.mjs','sync-public-data.mjs','verify-preview-ui.mjs'];
const sourceChanged=/^Error: (?:Source updated during sync\. Retry without publishing mixed data\.|Source UI changed during synchronization: [^\r\n]+)\r?$/m;

function runStep(name){
 const result=spawnSync(process.execPath,[fileURLToPath(new URL(name,import.meta.url))],{encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true});
 if(result.stdout)process.stdout.write(result.stdout);
 if(result.stderr)process.stderr.write(result.stderr);
 return result;
}

export async function syncPreview({run=runStep,wait=delay,onRetry=info=>console.warn(JSON.stringify(info)),maxAttempts=3,retryDelayMs=10000}={}){
 if(!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>3)throw Error('Invalid sync attempt limit');
 for(let attempt=1;attempt<=maxAttempts;attempt++){
  let restart=false;
  for(const step of steps){
   const result=await run(step);
   if(result.error)throw result.error;
   if(result.signal)throw Error('Sync step terminated by '+result.signal+': '+step);
   if(result.status===0)continue;
   if(step!=='verify-preview-ui.mjs'&&sourceChanged.test(result.stderr??'')&&attempt<maxAttempts){
    onRetry({event:'source_changed_retry',step,attempt,nextAttempt:attempt+1,maxAttempts,delayMs:retryDelayMs});
    await wait(retryDelayMs);restart=true;break;
   }
   throw Error('Preview sync stopped at '+step+' (attempt '+attempt+'/'+maxAttempts+', exit '+result.status+'). No deployment will be published.');
  }
  if(!restart)return {attempts:attempt};
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const result=await syncPreview();console.log(JSON.stringify({event:'preview_sync_complete',...result}));}
 catch(error){console.error(error);process.exitCode=1;}
}
