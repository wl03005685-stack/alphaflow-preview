import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {twseSession} from '../web/trading-calendar.mjs';
import {mergeReviewedActions} from '../scripts/merge-reviewed-actions.mjs';
import {validateReviewedActions,validateReviewedActionsAppend} from '../server/reviewed-actions-validation.mjs';

const dayAfter=date=>new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const hash=text=>createHash('sha256').update(text).digest('hex');

// The caller validates the saved feed before choosing this range. TWSE may
// return only a no-data message for an event-free day. Retain one known event
// in the query so its complete, dated result table can cover the new day too.
export function reviewedActionsQueryFrom(base){
 const next=dayAfter(base.through);
 const latest=base.records.reduce((date,row)=>row.market==='TWSE'&&row.date>=base.from&&row.date<=base.through&&row.date>date?row.date:date,'');
 return latest&&latest<next?latest:next;
}

// Before the evening collection, today's result table may still be incomplete.
// A known calendar is required even when the saved coverage already looks current.
export function reviewedActionsTarget(now=new Date()){
 const local=new Date(now.getTime()+8*3600000),today=local.toISOString().slice(0,10);
 if(!twseSession(today).known)throw Error('Trading calendar has not been reviewed for '+today);
 const start=local.getUTCHours()*60+local.getUTCMinutes()>=21*60+30?0:1;
 for(let i=start;i<32;i++){
  const candidate=new Date(local.getTime()-i*86400000).toISOString().slice(0,10),session=twseSession(candidate);
  if(!session.known)throw Error('Trading calendar has not been reviewed for '+candidate);
  if(session.open)return {today,targetThrough:candidate};
 }
 throw Error('No completed trading day in the reviewed calendar');
}

function saveEvidence(directory,file,raw){
 mkdirSync(directory,{recursive:true});
 const path=join(directory,file);
 if(existsSync(path)){if(readFileSync(path,'utf8')!==raw)throw Error('Saved action evidence differs');}
 else writeFileSync(path,raw,{flag:'wx'});
}

/** Fetch each public official results query once. Both must pass the existing
 * hash/schema/range importer before the public coverage can advance. */
export async function refreshReviewedActions(root,{now=new Date(),fetcher=fetch}={}){
 const file=join(root,'web/domestic-actions-reviewed.json'),state=join(root,'state');
 const report={status:'failed',checkedAt:now.toISOString(),targetThrough:null,previousThrough:null,through:null,addedCount:0,sources:[]};
 mkdirSync(state,{recursive:true});
 try{
  const rawBefore=readFileSync(file,'utf8'),base=JSON.parse(rawBefore);
  report.previousThrough=base.through;report.through=base.through;
  validateReviewedActions(base,{now:now.getTime()});
  const {today,targetThrough}=reviewedActionsTarget(now);report.targetThrough=targetThrough;
  if(base.through>=targetThrough){report.status='current';}
  else{
   const from=reviewedActionsQueryFrom(base),compact=date=>date.replaceAll('-','');
   const queries=[
    ['twse','TWSE',`https://www.twse.com.tw/exchangeReport/TWT49U?response=json&startDate=${compact(from)}&endDate=${compact(targetThrough)}`],
    ['tpex','TPEx',`https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=${from.replaceAll('-','/')}&endDate=${targetThrough.replaceAll('-','/')}&response=json`]
   ];
   const responses=await Promise.allSettled(queries.map(async([id,market,url])=>{
    const response=await fetcher(url,{signal:AbortSignal.timeout(30000),redirect:'error',cache:'no-store'});
    if(!response.ok)throw Error(market+' official actions HTTP '+response.status);
    const raw=await response.text();
    if(Buffer.byteLength(raw)>10*1024*1024)throw Error(market+' official action response is too large');
    const sha256=hash(raw),name=`actions-${id}-${from}-${targetThrough}-${sha256.slice(0,16)}.json`;
    saveEvidence(join(state,'action-evidence'),name,raw);
    return {id,market,raw,source:{file:name,url,sha256}};
   }));
   const failed=responses.filter(row=>row.status==='rejected');
   if(failed.length)throw Error(failed.map(row=>String(row.reason.message)).join('; '));
   const values=Object.fromEntries(responses.map(row=>[row.value.id,row.value]));
   const next=mergeReviewedActions({base,twse:values.twse.raw,tpex:values.tpex.raw,from,through:targetThrough,reviewedOn:today,sources:{twse:values.twse.source,tpex:values.tpex.source}});
   validateReviewedActionsAppend(base,next,{now:now.getTime()});
   // A result with zero rows is accepted only by the strict successful-table
   // schema in mergeReviewedActions; HTTP success or a no-data message is not enough.
   if(readFileSync(file,'utf8')!==rawBefore)throw Error('Action data changed during refresh; retry on the next run');
   writeFileSync(file+'.tmp',JSON.stringify(next)+'\n');renameSync(file+'.tmp',file);
   report.status='refreshed';report.through=next.through;report.addedCount=next.records.length-base.records.length;
   report.sources=Object.values(values).map(({market,raw,source})=>({market,sourceUrl:source.url,sha256:source.sha256,rowCount:market==='TWSE'?JSON.parse(raw).data.length:JSON.parse(raw).tables[0].data.length}));
  }
 }catch(error){report.error=String(error.message).slice(0,400);}
 writeFileSync(join(state,'actions-refresh.json.tmp'),JSON.stringify(report,null,2)+'\n');
 renameSync(join(state,'actions-refresh.json.tmp'),join(state,'actions-refresh.json'));
 return report;
}
