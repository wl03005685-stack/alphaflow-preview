import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {signedCollectorRequest,COLLECTOR_SITE} from './publisher.mjs';
import {validateOverseasData} from '../web/overseas-market.js';
import {collectorHash} from '../server/collector-protocol.mjs';
export async function refreshOverseas(root){
 const startedAt=new Date().toISOString();
 const response=await fetch(COLLECTOR_SITE+'/overseas-market-data.json',{cache:'no-store',signal:AbortSignal.timeout(60000)});if(!response.ok)throw Error('Overseas sync HTTP '+response.status);
 const base=validateOverseasData(await response.json()),file=join(root,'web/overseas-market-data.json');writeFileSync(file,JSON.stringify(base));
 execFileSync(process.execPath,['scripts/refresh-overseas-snapshot.mjs',join('state','overseas',startedAt.replace(/[:.]/g,'-'))],{cwd:root,timeout:240000,stdio:'pipe'});
 const data=validateOverseasData(JSON.parse(readFileSync(file))),privateJwk=JSON.parse(readFileSync(join(root,'state/private-key.json')));
 const receipt=await signedCollectorRequest('/api/collector/overseas',{data},privateJwk);
 const online=await fetch(COLLECTOR_SITE+'/overseas-market-data.json',{cache:'no-store',signal:AbortSignal.timeout(60000)}),body=await online.text();
 if(!online.ok||await collectorHash(body)!==receipt.sha256)throw Error('Overseas publication not verified');
 const result={startedAt,verifiedAt:new Date().toISOString(),status:'verified',generatedAt:data.generatedAt,sha256:receipt.sha256,latestDates:Object.values(data.constituents).reduce((a,s)=>(a[s.rows.at(-1).date]=(a[s.rows.at(-1).date]??0)+1,a),{})};
 mkdirSync(join(root,'state'),{recursive:true});writeFileSync(join(root,'state/overseas-last-verified.json.tmp'),JSON.stringify(result,null,2));renameSync(join(root,'state/overseas-last-verified.json.tmp'),join(root,'state/overseas-last-verified.json'));return result;
}
