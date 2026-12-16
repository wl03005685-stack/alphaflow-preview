import {createHash} from 'node:crypto';

const TWSE_FIELDS=['資料日期','股票代號','股票名稱','除權息前收盤價','除權息參考價','權值+息值','權/息','漲停價格','跌停價格','開盤競價基準','減除股利參考價','詳細資料','最近一次申報資料 季別/日期','最近一次申報每股 (單位)淨值','最近一次申報每股 (單位)盈餘'];
const TPEX_FIELDS=['除權息日期','代號','名稱','除權息前收盤價','除權息參考價','權值','息值','權值+息值','權/息','漲停價','跌停價','開始交易基準價','減除股利參考價','現金股利','每仟股無償配股','現金增資股數','現金增資認購價','公開承銷股數','員工認購股數','原股東認購股數','按持股比例仟股認購'];
const fail=message=>{throw new Error('Corporate action import rejected: '+message);};
const check=(condition,message)=>{if(!condition)fail(message);};
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const compact=date=>date.replaceAll('-','');
const nextDay=date=>new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const key=row=>row.market+'|'+row.symbol+'|'+row.date;
const validSymbol=value=>typeof value==='string'&&/^\d{4,6}[A-Z]?$/.test(value);
const numeric=(value,label)=>{
 check(typeof value==='string'&&/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value),label+' is not an unsigned decimal');
 const number=Number(value.replaceAll(',',''));
 check(Number.isFinite(number)&&number>=0,label+' is not finite and non-negative');
 return number;
};
function rocDate(value,market){
 const match=typeof value==='string'&&value.match(market==='TWSE'?/^(\d{3})年(\d{2})月(\d{2})日$/:/^(\d{3})\/(\d{2})\/(\d{2})$/);
 check(match,market+' row has an invalid date');
 const result=`${Number(match[1])+1911}-${match[2]}-${match[3]}`;
 check(validDate(result),market+' row has an impossible date');
 return result;
}
function evidence(raw,source,market,from,through){
 check(typeof raw==='string',market+' raw response must be the original UTF-8 text');
 check(source&&typeof source.file==='string'&&/^[\w.-]+$/.test(source.file),market+' evidence filename is invalid');
 const sha256=createHash('sha256').update(raw).digest('hex');
 check(typeof source.sha256==='string'&&source.sha256===sha256,market+' evidence SHA-256 mismatch');
 let url;try{url=new URL(source.url);}catch{fail(market+' evidence URL is invalid');}
 check(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&!url.port,market+' evidence URL is not a plain HTTPS source');
 const twse=market==='TWSE',expectedHost=twse?'www.twse.com.tw':'www.tpex.org.tw',expectedPath=twse?'/exchangeReport/TWT49U':'/www/zh-tw/bulletin/exDailyQ';
 check(url.hostname===expectedHost&&url.pathname===expectedPath,market+' evidence URL is not the official endpoint');
 const expected={response:'json',startDate:twse?compact(from):from.replaceAll('-','/'),endDate:twse?compact(through):through.replaceAll('-','/')};
 check([...url.searchParams].length===3&&Object.entries(expected).every(([name,value])=>url.searchParams.get(name)===value),market+' evidence URL does not match the query');
 let body;try{body=JSON.parse(raw);}catch{fail(market+' response is not JSON');}
 return {body,source:{file:source.file,url:source.url,sha256}};
}
function parseRows(body,source,market,from,through){
 const twse=market==='TWSE',fields=twse?TWSE_FIELDS:TPEX_FIELDS;
 let table;
 if(twse){
  check(body?.stat==='OK','TWSE response status is not OK');
  check(body.strDate===compact(from)&&body.endDate===compact(through),'TWSE response range mismatch');
  const roc=date=>`${Number(date.slice(0,4))-1911}年${date.slice(5,7)}月${date.slice(8,10)}日`;
  check(body.title===`${roc(from)} 至 ${roc(through)} 除權除息計算結果表`,'TWSE response title range mismatch');
  table=body;
 }else{
  check(body?.stat==='ok','TPEx response status is not ok');
  check(body.date===`${compact(from)}~${compact(through)}`,'TPEx response range mismatch');
  check(Array.isArray(body.tables)&&body.tables.length===1,'TPEx response must contain one complete table');
  table=body.tables[0];
 }
 check(Array.isArray(table.fields)&&JSON.stringify(table.fields)===JSON.stringify(fields),market+' response fields changed');
 check(Array.isArray(table.data),market+' response rows are missing');
 if(!twse||Object.hasOwn(table,'totalCount'))check(Number.isInteger(table.totalCount)&&table.totalCount===table.data.length,market+' response count mismatch');
 const seen=new Set();
 return table.data.map((row,index)=>{
  check(Array.isArray(row)&&row.length===fields.length,market+' row '+index+' has an unexpected length');
  const date=rocDate(row[0],market),symbol=row[1],name=typeof row[2]==='string'?row[2].trim():'',type=row[twse?6:8];
  check(date>=from&&date<=through,market+' row date is outside the query');
  check(validSymbol(symbol)&&name.length>0,market+' row identity is invalid');
  check((twse?['息','權','權息']:['除息','除權','除權息']).includes(type),market+' action type is unknown');
  const value=numeric(row[twse?5:13],market+' action value');
  // A combined rights/dividend amount is not a known cash payment. Do not
  // infer share delivery dates, even when the source contains a share ratio.
  const cash=type===(twse?'息':'除息')?value:null;
  const result={date,symbol,name,type,cash,market,sourceUrl:source.url,paymentDate:null,...(cash===null?{availabilityDate:null}:{})};
  check(!seen.has(key(result)),market+' response contains a duplicate action');seen.add(key(result));
  return result;
 });
}
function validateBase(base){
 check(base&&validDate(base.from)&&validDate(base.through)&&base.from<=base.through,'base coverage range is invalid');
 check(validDate(base.reviewedOn)&&base.reviewedOn>=base.through,'base review date is invalid');
 check(typeof base.scope==='string'&&base.scope.length>0&&Array.isArray(base.sources)&&Array.isArray(base.records),'base evidence is missing');
 const seen=new Map();
 for(const row of base.records){
  check(['TWSE','TPEx'].includes(row.market)&&validSymbol(row.symbol)&&validDate(row.date)&&row.date>=base.from&&row.date<=base.through,'base record identity or range is invalid');
  check(row.cash===null||typeof row.cash==='number'&&Number.isFinite(row.cash)&&row.cash>=0,'base action value is invalid');
  check(row.paymentDate==null||validDate(row.paymentDate),'base payment date is invalid');
  check(row.availabilityDate==null||validDate(row.availabilityDate),'base availability date is invalid');
  check(!seen.has(key(row)),'base contains a duplicate action');seen.set(key(row),row);
 }
 return seen;
}

/**
 * Merge complete official TWSE and TPEx result tables without writing files.
 * `twse`/`tpex` are original response text; sources contains each file, URL and
 * SHA-256. Overlapping queries may fill an earlier stock-filtered dataset, but
 * must agree with every saved record in that range. New coverage must connect
 * to the saved range. A failed validation cannot mutate or advance the base.
 */
export function mergeReviewedActions({base,twse,tpex,from,through,reviewedOn,sources}){
 const old=validateBase(base);
 check(validDate(from)&&validDate(through)&&from<=through,'query range is invalid');
 check(validDate(reviewedOn)&&reviewedOn>=through&&reviewedOn>=base.reviewedOn,'review date cannot precede the query or previous review');
 check(from<=nextDay(base.through)&&nextDay(through)>=base.from,'query would leave a coverage gap');
 const tw=evidence(twse,sources?.twse,'TWSE',from,through),tp=evidence(tpex,sources?.tpex,'TPEx',from,through);
 const rows=[...parseRows(tw.body,tw.source,'TWSE',from,through),...parseRows(tp.body,tp.source,'TPEx',from,through)],incoming=new Map(rows.map(row=>[key(row),row]));
 check(incoming.size===rows.length,'combined response contains a duplicate action');
 for(const [id,row] of old){
  if(row.date<from||row.date>through)continue;
  const updated=incoming.get(id);check(updated,'overlapping query omits a saved action: '+id);
  for(const field of ['date','symbol','name','type','cash','market'])check(updated[field]===row[field],'overlapping action conflicts on '+field+': '+id);
 }
 const result=structuredClone(base);
 for(const row of rows)if(!old.has(key(row)))result.records.push(row);
 for(const source of [tw.source,tp.source]){
  const sameFile=result.sources.find(item=>item.file===source.file);
  check(!sameFile||sameFile.sha256===source.sha256&&sameFile.url===source.url,'evidence filename already identifies different bytes or URL');
  if(!result.sources.some(item=>item.url===source.url&&item.sha256===source.sha256))result.sources.push(source);
 }
 result.records.sort((a,b)=>a.date.localeCompare(b.date)||a.symbol.localeCompare(b.symbol)||a.market.localeCompare(b.market));
 result.from=from<base.from?from:base.from;
 result.through=through>base.through?through:base.through;
 result.reviewedOn=reviewedOn;
 return result;
}
