import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {validateOverseasData} from '../web/overseas-market.js';
const output=resolve(process.argv[2]??'');if(!process.argv[2])throw Error('Capture directory required');mkdirSync(output,{recursive:true});
const path='web/overseas-market-data.json',old=JSON.parse(readFileSync(path)),reviewed=JSON.parse(readFileSync('docs/overseas-symbol-review.json'));
const symbols=[...new Set(reviewed.map(s=>s.providerSymbol))],captures=new Map();let at=0;
await Promise.all(Array.from({length:3},async()=>{while(at<symbols.length){const symbol=symbols[at++],s=reviewed.find(s=>s.providerSymbol===symbol);const response=await fetch(s.sourceUrl,{signal:AbortSignal.timeout(45000)});if(!response.ok)throw Error(symbol+' HTTP '+response.status);const raw=await response.text();writeFileSync(join(output,symbol+'.json'),raw);captures.set(symbol,{raw,capturedAt:new Date().toISOString()});}}));
const dateAt=(time,zone)=>new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(time));
const constituents={};
for(const r of reviewed){
 const {raw,capturedAt}=captures.get(r.providerSymbol),result=JSON.parse(raw).chart?.result?.[0],m=result?.meta,s=old.constituents[r.symbol];
 if(!m||m.symbol!==r.providerSymbol||m.currency!==r.currency||m.exchangeName!==r.exchange||m.exchangeTimezoneName!==r.timeZone||m.instrumentType!=='EQUITY'||(m.longName??m.shortName)!==r.providerName)throw Error('Identity review required '+r.symbol);
 const localDate=dateAt(capturedAt,r.timeZone),hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:r.timeZone,hour:'2-digit',hourCycle:'h23'}).format(new Date(capturedAt)));
 // Conservative day completion: Asian sessions (including Korean after-market) have ended by 21:00.
 const sameDayFinalized=(['JPX','KSC','KOE','HKG','SHZ'].includes(r.exchange)&&hour>=21)||(['NMS','NGM','NCM','NYQ'].includes(r.exchange)&&hour>=17);
 const accept=date=>date<localDate||(sameDayFinalized&&date===localDate);
 const q=result.indicators.quote[0],adj=result.indicators.adjclose?.[0]?.adjclose,rows=[],missingRows=[];
 for(let i=0;i<result.timestamp.length;i++){const date=dateAt(result.timestamp[i]*1000,r.timeZone);if(!accept(date))continue;const row={date,open:q.open[i],high:q.high[i],low:q.low[i],close:q.close[i],volume:q.volume[i],adjustedClose:adj?.[i]??null};if(['open','high','low','close','volume'].some(k=>!Number.isFinite(row[k]))){missingRows.push({date,reason:'incomplete_provider_bar'});continue;}if(row.open<row.low||row.open>row.high||row.close<row.low||row.close>row.high||row.low<=0){missingRows.push({date,reason:'inconsistent_provider_ohlc'});continue;}rows.push(row);}
 const first=dateAt(result.timestamp[0]*1000,r.timeZone);
 const dividends=Object.values(result.events?.dividends??{}).map(e=>({date:dateAt(e.date*1000,r.timeZone),amount:e.amount})).filter(e=>accept(e.date));
 const splits=Object.values(result.events?.splits??{}).map(e=>({date:dateAt(e.date*1000,r.timeZone),ratio:e.numerator/e.denominator})).filter(e=>accept(e.date));
 constituents[r.symbol]={...s,...r,capturedAt,localDateAtCapture:localDate,sameDayFinalized,captureSha256:createHash('sha256').update(raw).digest('hex'),priorCaptures:[...(s.priorCaptures??[]),{sha256:s.captureSha256,generatedAt:old.generatedAt,retainedBefore:first}],rows:[...s.rows.filter(e=>e.date<first),...rows],missingRows:[...s.missingRows.filter(e=>e.date<first),...missingRows],dividends:[...s.dividends.filter(e=>e.date<first),...dividends],splits:[...s.splits.filter(e=>e.date<first),...splits]};
}
const data={...old,limitations:old.limitations.map(s=>s.includes('尚未接入每日')?'已接入主機排程補抓，更新成功以線上 hash 核對為準。':s),refreshMode:'scheduled_reviewed_symbols',generatedAt:new Date().toISOString(),constituents};writeFileSync(join(output,'candidate.json'),JSON.stringify(data));validateOverseasData(data);writeFileSync(path,JSON.stringify(data));
const report={generatedAt:data.generatedAt,series:Object.values(constituents).map(s=>({symbol:s.symbol,latest:s.rows.at(-1).date,missing:s.missingRows}))};writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({generatedAt:data.generatedAt,latestCounts:report.series.reduce((a,s)=>(a[s.latest]=(a[s.latest]??0)+1,a),{})}));
