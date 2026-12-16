export class DataError extends Error { constructor(code,message,status=422){super(message);this.code=code;this.status=status;} }
export const MAX_BYTES=262144;
export function validateSnapshot(input){
 const fail=(code,message)=>{throw new DataError(code,message);};
 if(!input||typeof input!=='object'||Array.isArray(input))fail('INVALID_DOCUMENT','資料必須是快照物件');
 if(input.schemaVersion!==1)fail('SCHEMA_VERSION','不支援的快照格式版本');
 if(!/^\d{4,6}[A-Z]?$/.test(input.fundSymbol??''))fail('FUND_SYMBOL','基金代碼格式不正確');
 if(!/^[a-z0-9][a-z0-9._-]{2,100}$/.test(input.sourceId??''))fail('SOURCE_ID','缺少穩定的來源識別碼');
 let url;try{url=new URL(input.sourceUrl);}catch{fail('SOURCE_URL','來源必須是有效 HTTPS 網址');}
 if(url.protocol!=='https:'||url.username||url.password||url.href.length>1500)fail('SOURCE_URL','來源必須是無帳密的 HTTPS 網址');
 if(typeof input.asOf!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(input.asOf)||!Number.isFinite(Date.parse(input.asOf))||new Date(input.asOf).toISOString().slice(0,10)!==input.asOf)fail('AS_OF','資料日期無效');
 if(input.publishedAt!==null&&(typeof input.publishedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(input.publishedAt)||!Number.isFinite(Date.parse(input.publishedAt))))fail('PUBLICATION_TIME','公開時間需包含時區，未知時填 null');
 if(!['real','synthetic'].includes(input.dataKind))fail('DATA_KIND','必須標示真實資料或合成資料');
 if(!['full_equity','partial_equity','pcf','unknown'].includes(input.coverage))fail('COVERAGE','必須標示資料範圍，PCF 不能當成完整持股');
 if(input.sharesBasis!=='actual_shares')fail('SHARE_BASIS','必須使用實際持有股數；不接受每申購單位籃子數量');
 const validNumber=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1e15;
 if(input.fundUnits!==null&&(!validNumber(input.fundUnits)||input.fundUnits<=0))fail('FUND_UNITS','基金單位數必須大於零，未知時填 null');
 if(!Array.isArray(input.holdings)||input.holdings.length<1||input.holdings.length>2000||input.rowCount!==input.holdings.length)fail('ROW_COUNT','筆數宣告與實際內容不一致，或沒有有效持股');
 const seen=new Set();let sum=0;
 const holdings=input.holdings.map(row=>{
  if(!row||typeof row!=='object')fail('HOLDING','持股列無效');
  const symbol=typeof row.symbol==='string'?row.symbol.trim().toUpperCase().replace(/\s+/g,' '):'';
  if(!/^[A-Z0-9][A-Z0-9 .:_/-]{0,39}$/.test(symbol))fail('SECURITY_ID','股票識別碼無效');
  if(seen.has(symbol))fail('DUPLICATE_SECURITY','存在重複股票識別碼');seen.add(symbol);
  if(!validNumber(row.shares))fail('SHARES','股數不可為空、負數、布林值或文字');
  if(row.weightPercent!==null&&(!validNumber(row.weightPercent)||row.weightPercent>100))fail('WEIGHT','權重必須介於 0 與 100，未知時填 null');
  sum+=row.weightPercent??0;
  return {symbol,shares:row.shares,weightPercent:row.weightPercent};
 });
 if(sum>100.1)fail('WEIGHT_SUM','股票權重總和超過合理範圍');
 return {schemaVersion:1,fundSymbol:input.fundSymbol,sourceId:input.sourceId,sourceUrl:url.href,asOf:input.asOf,publishedAt:input.publishedAt,dataKind:input.dataKind,coverage:input.coverage,sharesBasis:input.sharesBasis,fundUnits:input.fundUnits,rowCount:holdings.length,holdings};
}
export function compareSnapshots(left,right,options={}){
 const a=validateSnapshot(left),b=validateSnapshot(right);
 const reject=(code,message)=>{throw new DataError(code,message);};
 if(a.fundSymbol!==b.fundSymbol)reject('FUND_MISMATCH','不能比較不同基金');
 if(a.sourceId!==b.sourceId||new URL(a.sourceUrl).hostname!==new URL(b.sourceUrl).hostname)reject('SOURCE_MISMATCH','不能混合不同來源比較');
 if(a.dataKind!==b.dataKind)reject('KIND_MISMATCH','真實與合成資料不能混算');
 if(a.asOf>=b.asOf)reject('DATE_ORDER','請選擇較早與較晚的不同日期');
 if(a.coverage!=='full_equity'||b.coverage!=='full_equity')reject('INCOMPLETE_PAIR','只有兩期都宣告為完整股票持股才能比較；部分清單或 PCF 不能推論移除');
 const checked=options.corporateActions==='confirmed_none';
 const normalized=checked&&a.fundUnits!==null&&b.fundUnits!==null;
 const A=new Map(a.holdings.map(r=>[r.symbol,r])),B=new Map(b.holdings.map(r=>[r.symbol,r]));
 const rows=[...new Set([...A.keys(),...B.keys()])].sort().map(symbol=>{
  const x=A.get(symbol),y=B.get(symbol),before=x?.shares??0,after=y?.shares??0;
  let category=before===0&&after>0?'added':before>0&&after===0?'removed':'present';
  let normalizedChange=null;
  if(normalized){const v1=before/a.fundUnits,v2=after/b.fundUnits;normalizedChange=v2-v1;const tolerance=1e-10*Math.max(Math.abs(v1),Math.abs(v2),1e-12);if(category==='present')category=Math.abs(normalizedChange)<=tolerance?'unchanged':normalizedChange>0?'increased':'decreased';}
  return {symbol,beforeShares:before,afterShares:after,rawChange:after-before,weightChange:x?.weightPercent!=null&&y?.weightPercent!=null?y.weightPercent-x.weightPercent:null,normalizedChange,category};
 });
 const counts=Object.fromEntries(['added','removed','increased','decreased','unchanged','present'].map(k=>[k,rows.filter(r=>r.category===k).length]));
 return {fundSymbol:a.fundSymbol,from:a.asOf,to:b.asOf,dataKind:a.dataKind,sourceId:a.sourceId,normalized,counts,rows,publicationTimesKnown:a.publishedAt!==null&&b.publishedAt!==null,warnings:['完整性由匯入資料宣告，未經獨立來源核實。','這是兩個日期間的持股差異，不是逐筆成交或動機。',...(checked?['無公司行動由使用者確認，並非系統核實。']:['公司行動未核對，停用每基金單位增減判定；新增／移除也可能受改名、合併影響。']),...(!normalized?['缺少基金單位數或公司行動確認，不判定持續持有股票的配置增減。']:[]),...(!a.publishedAt||!b.publishedAt?['公開時間未知，不可計入事前預測績效。']:[])]};
}
