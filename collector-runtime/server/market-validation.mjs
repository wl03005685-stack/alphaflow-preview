// Daily refresh may append official price observations, never rewrite prior evidence.
export function validateMarketAppend(before,next,today=new Date().toISOString().slice(0,10)){
 const fail=()=>{throw Object.assign(Error('Invalid append-only market update'),{status:422});};
 const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 for(const k of new Set([...Object.keys(before),...Object.keys(next)]))if(!['generatedAt','fundPrices','constituents'].includes(k)&&!equal(before[k],next[k]))fail();
 if(!Number.isFinite(Date.parse(next.generatedAt))||Date.parse(next.generatedAt)<Date.parse(before.generatedAt))fail();
 for(const group of ['fundPrices','constituents']){
  const old=before[group]??{},fresh=next[group];if(!fresh||typeof fresh!=='object'||Array.isArray(fresh))fail();
  for(const symbol of Object.keys(old))if(!fresh[symbol])fail();
  for(const [symbol,s] of Object.entries(fresh)){
   if(group==='fundPrices'?!['00981A','00982A','00403A','00405A','00988A','00990A','00400A','00980A','00985A','00999A','00415A','00992A','00993A','00991A','00406A','00984A','00995A','00987A','00410A','00408A','00994A','00407A','00996A','0050'].includes(symbol):!/^\d{4,6}$/.test(symbol))fail();
   const prior=old[symbol];if(equal(prior,s))continue;
   if(s.symbol!==symbol||!['TWSE','TPEx'].includes(s.market)||!Array.isArray(s.rows)||!Array.isArray(s.sourceUrls))fail();
   if(prior&&(s.market!==prior.market||s.rows.length<prior.rows.length||!equal(s.rows.slice(0,prior.rows.length),prior.rows)||prior.sourceUrls.some(u=>!s.sourceUrls.includes(u))))fail();
   for(const url of s.sourceUrls.filter(u=>!prior?.sourceUrls.includes(u))){
    const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password)fail();
    const twse=u.hostname==='www.twse.com.tw'&&u.pathname==='/exchangeReport/STOCK_DAY'&&u.searchParams.get('stockNo')===symbol;
    const tpex=u.hostname==='www.tpex.org.tw'&&u.pathname==='/www/zh-tw/afterTrading/tradingStock'&&u.searchParams.get('code')===symbol;
    if(!twse&&!tpex)fail();
   }
   let last=prior?.rows.at(-1)?.date??'';
   for(const r of s.rows.slice(prior?.rows.length??0)){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!Number.isFinite(Date.parse(r.date))||new Date(r.date).toISOString().slice(0,10)!==r.date||r.date<=last||r.date>today)fail();
    if(!['volume','turnover','open','high','low','close','trades'].every(k=>Number.isFinite(r[k])&&r[k]>=0)||r.low>r.high||r.open<r.low||r.open>r.high||r.close<r.low||r.close>r.high||r.close<=0)fail();
    last=r.date;
   }
  }
 }
 return true;
}
