import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {pacedOfficialFetch} from './official-price-fetch.mjs';
import {validateMarketAppend} from '../server/market-validation.mjs';
const numeric=x=>{const s=String(x).replaceAll(',','').trim();return /^\d+(?:\.\d+)?$/.test(s)?Number(s):NaN;};
const date=x=>{const m=String(x).match(/^(\d{3})\/(\d{2})\/(\d{2})(?:[＊*])?$/);if(!m)throw Error('Unexpected official price date');const value=`${Number(m[1])+1911}-${m[2]}-${m[3]}`;if(new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)throw Error('Invalid official price date');return value;};
export async function priceMonth(symbol,month,{fetcher=fetch,knownMarket}={}){
 const twse=`https://www.twse.com.tw/exchangeReport/STOCK_DAY?response=json&date=${month.replace('-','')}01&stockNo=${symbol}`;
 const tpex=`https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=${symbol}&date=${month.replace('-','/')}%2F01&response=json`;
 for(const [market,url,multiplier] of [['TWSE',twse,1],['TPEx',tpex,1000]]){
  if(knownMarket&&market!==knownMarket)continue;
  const response=await fetcher(url,{signal:AbortSignal.timeout(15000),redirect:'error'});if(!response.ok)throw Error('Official price HTTP '+response.status);
  const data=await response.json(),raw=market==='TWSE'?(data.stat==='OK'?data.data:null):data.tables?.[0]?.data;
  if(!raw?.length)continue;
  const rows=raw.map(r=>({date:date(r[0]),volume:numeric(r[1])*multiplier,turnover:numeric(r[2])*multiplier,open:numeric(r[3]),high:numeric(r[4]),low:numeric(r[5]),close:numeric(r[6]),trades:numeric(r[8])})).filter(r=>[r.open,r.high,r.low,r.close].every(x=>Number.isFinite(x)&&x>0));
  return {symbol,market,sourceUrls:[url],rows};
 }
 throw Error('No official daily prices');
}
export function appendPriceSeries(prior,chunk){
 if(prior&&prior.market!==chunk.market)throw Error('Market changed; review required');
 const last=prior?.rows.at(-1)?.date??'';
 // Prior rows stay byte-identical; historical source corrections require review.
 const added=chunk.rows.filter(r=>r.date>last).sort((a,b)=>a.date.localeCompare(b.date));
 return {...chunk,sourceUrls:[...new Set([...(prior?.sourceUrls??[]),...chunk.sourceUrls])],rows:[...(prior?.rows??[]),...added]};
}
export async function refreshMarketPrices(root,{fetcher=fetch,now=new Date(),budgetMs=300000,onlySymbols=null,skipCurrentThrough=null}={}){
 fetcher=pacedOfficialFetch(fetcher);
 const file=join(root,'web/market-data.json'),before=JSON.parse(readFileSync(file,'utf8')),next=structuredClone(before),today=new Date(now.getTime()+8*3600000).toISOString().slice(0,10);
 const targetDate=skipCurrentThrough;
 if(targetDate!==null&&(typeof targetDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)||!Number.isFinite(Date.parse(targetDate+'T00:00:00Z'))||new Date(targetDate+'T00:00:00Z').toISOString().slice(0,10)!==targetDate||targetDate>today))throw Error('Invalid current-price target date');
 const month=today.slice(0,7),prev=new Date(today+'T00:00:00Z');prev.setUTCDate(1);prev.setUTCMonth(prev.getUTCMonth()-1);const previous=prev.toISOString().slice(0,7);
 const catalog=JSON.parse(readFileSync(join(root,'web/catalog.json'),'utf8'));
 const domestic=new Set(['00981A','00982A','00403A','00405A','00400A','00980A','00985A','00999A','00415A','00992A','00993A','00984A','00995A','00987A','00410A','00408A','00994A','00407A','00996A','00991A','00406A']),symbols=new Set(Object.keys(next.constituents));
 for(const e of catalog.snapshots){const s=JSON.parse(readFileSync(join(root,'web',e.path.slice(1)),'utf8'));if(domestic.has(s.fundSymbol))for(const h of s.holdings)if(/^\d{4,6}$/.test(h.symbol))symbols.add(h.symbol);}
 if(onlySymbols!==null&&(!Array.isArray(onlySymbols)||onlySymbols.some(s=>!/^\d{4,6}[A-Z]?$/.test(s))))throw Error('Invalid scoped price symbols');
 const selected=onlySymbols===null?null:new Set(onlySymbols);
 const jobs=[...new Set([...Object.keys(next.fundPrices),'00400A','00980A','00985A','00999A','00415A','00992A','00993A','00984A','00995A','00987A','00410A','00408A','00994A','00407A','00996A','00991A','00406A'])].map(s=>['fundPrices',s]).concat([...symbols].sort().map(s=>['constituents',s])).filter(([,symbol])=>selected===null||selected.has(symbol));
 // A newly observed third-party holding may not exist in the older official
 // catalog yet. An explicit missing-stock request must still create its job.
 if(selected)for(const symbol of selected)if(/^\d{4,6}$/.test(symbol)&&!jobs.some(([,s])=>s===symbol))jobs.push(['constituents',symbol]);
 const report={startedAt:now.toISOString(),targetDate,alreadyCurrent:[],appendedRows:0,updated:[],failed:[],deferred:[],historicalGaps:[]};let cursor=0;const deadline=Date.now()+budgetMs;
 await Promise.all(Array.from({length:2},async()=>{while(cursor<jobs.length){const [group,symbol]=jobs[cursor++];
  // Only the caller can choose the completed Taiwan session. A newer last row
  // alone is insufficient: require one exact target row with a valid close.
  const rows=next[group][symbol]?.rows,targetRows=targetDate&&Array.isArray(rows)?rows.filter(row=>row.date===targetDate):[];
  if(targetDate&&targetRows.length===1&&Number.isFinite(targetRows[0].close)&&targetRows[0].close>0){report.alreadyCurrent.push(symbol);continue;}
  if(Date.now()>deadline){report.deferred.push(symbol);continue;}
  try{let series=next[group][symbol],last=series?.rows.at(-1)?.date;const range=last&&last.slice(0,7)>=month?[month]:[previous,month];
   if(last&&last.slice(0,7)<previous)report.historicalGaps.push(symbol);
   const oldCount=series?.rows.length??0;
   for(const m of range){const chunk=await priceMonth(symbol,m,{fetcher,knownMarket:series?.market});chunk.rows=chunk.rows.filter(r=>r.date<=today);series=appendPriceSeries(series,chunk);}
   if(series.rows.length>oldCount){next[group][symbol]=series;report.appendedRows+=series.rows.length-oldCount;report.updated.push(symbol);}
  }catch(error){if(error.deferred)report.deferred.push(symbol);else report.failed.push({symbol,message:String(error.message).slice(0,120)});}
 }}));
 if(report.appendedRows){next.generatedAt=new Date().toISOString();validateMarketAppend(before,next,today);writeFileSync(file+'.tmp',JSON.stringify(next));renameSync(file+'.tmp',file);}
 report.finishedAt=new Date().toISOString();writeFileSync(join(root,'state/market-refresh.json'),JSON.stringify(report,null,2));return report;
}
