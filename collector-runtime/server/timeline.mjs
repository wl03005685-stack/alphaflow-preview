import {validateSnapshot} from './engine.mjs';
export function buildTimeline(entries){
 const groups=new Map();
 for(const e of entries){const s=validateSnapshot(e.snapshot);if(s.dataKind!=='real'||s.coverage!=='full_equity')continue;const key=s.fundSymbol+'|'+s.sourceId;const group=groups.get(key)??[];if(group.some(x=>x.snapshot.asOf===s.asOf))throw Error('Duplicate timeline date');group.push(e);groups.set(key,group);}
 const funds=[];
 for(const entries of groups.values()){
  entries.sort((a,b)=>a.snapshot.asOf.localeCompare(b.snapshot.asOf));const pairs=[];
  for(let i=1;i<entries.length;i++){
   const before=entries[i-1],after=entries[i],a=before.snapshot,b=after.snapshot;
   const prior=new Map(a.holdings.map(r=>[r.symbol,r])),next=new Map(b.holdings.map(r=>[r.symbol,r]));
   const rows=[...new Set([...prior.keys(),...next.keys()])].sort().map(symbol=>{const x=prior.get(symbol),y=next.get(symbol),p=x?.shares??0,n=y?.shares??0,delta=n-p;const kind=p===0&&n>0?'added':p>0&&n===0?'removed':delta>0?'increased':delta<0?'decreased':'unchanged';return {symbol,name:y?.name??x?.name??symbol,beforeShares:p,afterShares:n,delta,kind,beforeWeight:x?.weightPercent??null,afterWeight:y?.weightPercent??null,perMillionUnitsChange:a.fundUnits&&b.fundUnits?(n/b.fundUnits-p/a.fundUnits)*1e6:null};});
   pairs.push({from:a.asOf,to:b.asOf,beforePath:before.path,afterPath:after.path,beforeUnits:a.fundUnits,afterUnits:b.fundUnits,spanDays:Math.round((Date.parse(b.asOf)-Date.parse(a.asOf))/86400000),counts:Object.fromEntries(['added','removed','increased','decreased','unchanged'].map(k=>[k,rows.filter(r=>r.kind===k).length])),rows});
  }
  funds.push({fundSymbol:entries[0].snapshot.fundSymbol,sourceId:entries[0].snapshot.sourceId,dates:entries.map(e=>({asOf:e.snapshot.asOf,path:e.path,rows:e.snapshot.rowCount,sourceUrl:e.snapshot.sourceUrl,observedOn:e.snapshot.observation?.observedOn??null,announcementDate:e.snapshot.observation?.announcementDate??null,uploadTimeDisplayed:e.snapshot.observation?.uploadTimeDisplayed??null,scope:e.snapshot.observation?.scope??'',stockAssetReconciled:e.snapshot.observation?.stockAssetsTwd!=null})),pairs});
 }
 return {funds,warnings:['異動代表兩個持股資料日之間的淨變化，不是完整成交明細。','跨日區間不拆分為假造的每日交易；缺少日期保留為缺口。','基金申贖、公司行動尚未完整核對；每百萬基金單位差額僅供量測對照。']};
}
