import {domesticDateTarget} from '../web/trading-calendar.mjs';
import {mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
export function writeRunState(root,state){mkdirSync(join(root,'state'),{recursive:true});const file=join(root,'state/task-status.json');writeFileSync(file+'.tmp',JSON.stringify({...state,updatedAt:new Date().toISOString()},null,2));renameSync(file+'.tmp',file);}
// The morning's completed session is yesterday, not the still-open/next
// session. After 16:00 Taipei the exchange's daily files can include today.
export function completedMarketTarget(now=new Date()){
 const local=new Date(now.getTime()+8*3600000);
 return domesticDateTarget(new Date(now.getTime()-(local.getUTCHours()<16?86400000:0))).targetAsOf;
}
export function missingCurrentDomestic(report,now=new Date()){
 const target=domesticDateTarget(now);
 if(!target.afterCollectionTime||!target.targetAsOf)return [];
 return ['00981A','00403A','00405A','00982A','00400A','00980A','00985A','00999A','00415A','00992A','00993A','00984A','00995A','00987A','00410A','00408A','00994A','00407A','00996A','00991A','00406A'].filter(s=>report.funds[s]&&report.funds[s].outcome!=='failed'&&report.funds[s].latestOfficialAsOf<target.targetAsOf);
}
