// Worker-safe validation for the signed, append-only official action feed.
// Raw response bytes and table schemas are checked by the collector importer;
// this boundary checks the resulting evidence references and immutable history.
const reviewedActionsScope='TWSE/TPEx ex-right and ex-dividend results only; not complete split, capital-reduction or delisting coverage';
const reviewedActionsCheck=(condition,message)=>{if(!condition)throw Object.assign(new Error('Invalid reviewed actions update: '+message),{status:422});};
const reviewedActionsDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const reviewedActionsDayAfter=date=>new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const reviewedActionsKey=row=>row.market+'|'+row.symbol+'|'+row.date;
const reviewedActionsObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const reviewedActionsEqual=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function reviewedActionsKeys(value,required,optional=[]){
 reviewedActionsCheck(reviewedActionsObject(value)&&required.every(key=>Object.hasOwn(value,key))&&Object.keys(value).every(key=>required.includes(key)||optional.includes(key)),'unexpected schema');
}
function reviewedActionsSource(source){
 reviewedActionsKeys(source,['file','url','sha256']);
 reviewedActionsCheck(typeof source.file==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(source.file)&&/^[a-f0-9]{64}$/.test(source.sha256),'invalid evidence filename or SHA-256');
 let url;try{url=new URL(source.url);}catch{reviewedActionsCheck(false,'invalid evidence URL');}
 reviewedActionsCheck(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash,'invalid evidence origin');
 const market=url.hostname==='www.twse.com.tw'&&url.pathname==='/exchangeReport/TWT49U'?'TWSE':url.hostname==='www.tpex.org.tw'&&url.pathname==='/www/zh-tw/bulletin/exDailyQ'?'TPEx':null;
 reviewedActionsCheck(market,'non-official evidence endpoint');
 const convert=value=>market==='TWSE'&&/^\d{8}$/.test(value??'')?value.slice(0,4)+'-'+value.slice(4,6)+'-'+value.slice(6):market==='TPEx'&&/^\d{4}\/\d{2}\/\d{2}$/.test(value??'')?value.replaceAll('/','-'):null;
 const from=convert(url.searchParams.get('startDate')),through=convert(url.searchParams.get('endDate'));
 reviewedActionsCheck([...url.searchParams].length===3&&url.searchParams.getAll('response').length===1&&url.searchParams.getAll('startDate').length===1&&url.searchParams.getAll('endDate').length===1&&url.searchParams.get('response')==='json'&&reviewedActionsDate(from)&&reviewedActionsDate(through)&&from<=through,'invalid evidence query range');
 return {market,from,through};
}

export function validateReviewedActions(value,{now=Date.now()}={}){
 reviewedActionsKeys(value,['reviewedOn','from','through','scope','sources','records']);
 const today=new Date(now+8*3600000).toISOString().slice(0,10);
 reviewedActionsCheck(reviewedActionsDate(value.from)&&reviewedActionsDate(value.through)&&reviewedActionsDate(value.reviewedOn)&&value.from<=value.through&&value.through<=value.reviewedOn&&value.reviewedOn<=today,'invalid or future coverage/review date');
 reviewedActionsCheck(value.scope===reviewedActionsScope,'coverage scope changed');
 reviewedActionsCheck(Array.isArray(value.sources)&&value.sources.length>0&&value.sources.length<=10000&&Array.isArray(value.records)&&value.records.length<=100000,'missing evidence or records');
 const sources=new Map(),files=new Set(),ranges=new Map();
 for(const source of value.sources){
  const range=reviewedActionsSource(source);
  reviewedActionsCheck(!files.has(source.file)&&!sources.has(source.url),'duplicate evidence filename or URL');
  reviewedActionsCheck(range.from>=value.from&&range.through<=value.through,'evidence range outside coverage');
  files.add(source.file);sources.set(source.url,range);
  const id=range.from+'|'+range.through,markets=ranges.get(id)??new Set();
  reviewedActionsCheck(!markets.has(range.market),'duplicate market query');markets.add(range.market);ranges.set(id,markets);
 }
 let cursor=value.from;
 for(const [range,markets] of [...ranges].sort(([a],[b])=>a.localeCompare(b))){
  const [from,through]=range.split('|');
  reviewedActionsCheck(markets.size===2,'both official markets must cover the same query range');
  reviewedActionsCheck(from<=cursor,'evidence coverage gap');
  if(through>=cursor)cursor=reviewedActionsDayAfter(through);
 }
 reviewedActionsCheck(cursor>value.through,'coverage exceeds official evidence');
 const seen=new Set();
 for(const row of value.records){
  reviewedActionsKeys(row,['date','symbol','name','type','cash','market','sourceUrl','paymentDate'],['availabilityDate','bonusSharesPerThousand','detailUrl','detailSha256']);
  const source=sources.get(row.sourceUrl),cashOnly=row.type===(row.market==='TWSE'?'息':'除息');
  reviewedActionsCheck(source&&source.market===row.market&&reviewedActionsDate(row.date)&&row.date>=source.from&&row.date<=source.through,'record lacks matching official evidence');
  reviewedActionsCheck(typeof row.symbol==='string'&&/^\d{4,6}[A-Z]?$/.test(row.symbol)&&typeof row.name==='string'&&row.name.trim().length>0&&row.name.length<=200,'invalid record identity');
  reviewedActionsCheck((row.market==='TWSE'?['息','權','權息']:['除息','除權','除權息']).includes(row.type),'invalid action type');
  reviewedActionsCheck(cashOnly?typeof row.cash==='number'&&Number.isFinite(row.cash)&&row.cash>=0:row.cash===null,'invalid cash action value');
  reviewedActionsCheck(row.paymentDate===null||reviewedActionsDate(row.paymentDate)&&row.paymentDate>=row.date,'invalid payment date');
  reviewedActionsCheck(!Object.hasOwn(row,'availabilityDate')||row.availabilityDate===null||reviewedActionsDate(row.availabilityDate)&&row.availabilityDate>=row.date,'invalid share availability date');
  if(['bonusSharesPerThousand','detailUrl','detailSha256'].some(key=>Object.hasOwn(row,key))){
   reviewedActionsCheck(row.market==='TWSE'&&!cashOnly&&typeof row.bonusSharesPerThousand==='number'&&Number.isFinite(row.bonusSharesPerThousand)&&row.bonusSharesPerThousand>=0&&/^[a-f0-9]{64}$/.test(row.detailSha256),'invalid detailed share evidence');
   const expected='https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail?STK_NO='+row.symbol+'&T1='+row.date.replaceAll('-','')+'&response=json';
   reviewedActionsCheck(row.detailUrl===expected,'invalid detailed share source');
  }
  reviewedActionsCheck(!seen.has(reviewedActionsKey(row)),'duplicate action');seen.add(reviewedActionsKey(row));
 }
 return value;
}

export function validateReviewedActionsAppend(before,after,options={}){
 validateReviewedActions(before,options);validateReviewedActions(after,options);
 reviewedActionsCheck(after.from===before.from&&after.through>=before.through&&after.reviewedOn>=before.reviewedOn,'coverage or review date regressed');
 const fresh=new Map(after.records.map(row=>[reviewedActionsKey(row),row])),old=new Set(before.records.map(reviewedActionsKey));
 for(const row of before.records)reviewedActionsCheck(reviewedActionsEqual(row,fresh.get(reviewedActionsKey(row))),'saved action changed or removed');
 for(const source of before.sources)reviewedActionsCheck(after.sources.some(row=>reviewedActionsEqual(source,row)),'saved evidence changed or removed');
 for(const row of after.records){
  if(old.has(reviewedActionsKey(row)))continue;
  reviewedActionsCheck(row.date>before.through,'new action inside reviewed history requires manual review');
  const cashOnly=row.type===(row.market==='TWSE'?'息':'除息');
  reviewedActionsKeys(row,['date','symbol','name','type','cash','market','sourceUrl','paymentDate'],cashOnly?[]:['availabilityDate']);
  reviewedActionsCheck(row.paymentDate===null&&(cashOnly||row.availabilityDate===null),'new actions cannot infer payment or share availability');
 }
 return after;
}
