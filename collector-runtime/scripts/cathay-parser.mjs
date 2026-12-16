const need=(t,p)=>{const m=t.match(p);if(!m)throw Error('Missing Cathay field: '+p);return m[1];};
const num=s=>{if(!/^[\d,]+(?:\.\d+)?$/.test(s))throw Error('Invalid Cathay number');return Number(s.replaceAll(',',''));};
export function parseCathay(c){
 if(c.transport==='cathay_public_api')return parseCathayAPI(c);
 if(c.fundSymbol!=='00400A'||c.sourceUrl!=='https://www.cathaysite.com.tw/ETF/detail/EEA?tab=etf3'||!c.text.includes('00400A 國泰台股動能高息主動式ETF基金'))throw Error('Unexpected Cathay source');
 const t=c.text,asOf=need(t,/淨值\((\d{4}\/\d{2}\/\d{2})\)/).replaceAll('/','-');
 if(c.queryDate!==asOf)throw Error('Cathay holdings and NAV date mismatch');
 const netAssetsTwd=num(need(t,/基金資產總淨值\s*([\d,]+)新台幣/)),fundUnits=num(need(t,/基金在外流通單位數\s*([\d,]+)/)),nav=num(need(t,/基金每單位淨值\s*([\d.]+)新台幣/)),stockAssetsTwd=num(need(t,/資產成分\s*幣別皆為新台幣\s*股票\s*\$ ([\d,]+)/));
 if(Math.abs(netAssetsTwd/fundUnits-nav)>.005001)throw Error('Cathay NAV mismatch');
 const lines=need(t,/證券代碼\n股票名稱\n股數\n持股權重\n([\s\S]*?)\n全部收合\n(?:期貨|其他資產)(?=\n|$)/).trim().split('\n');
 if(lines.length%4)throw Error('Malformed Cathay equity table');
 const holdings=[];for(let i=0;i<lines.length;i+=4){const [symbol,name,shares,w]=lines.slice(i,i+4);if(!/^\d{4,6}$/.test(symbol)||!name||!w.endsWith('%'))throw Error('Malformed Cathay equity row');holdings.push({symbol,name,shares:num(shares),weightPercent:num(w.slice(0,-1))});}
 if(holdings.length!==c.expectedRowCount||!Number.isInteger(c.expectedRowCount)||Math.abs(holdings.reduce((a,h)=>a+h.weightPercent,0)-stockAssetsTwd/netAssetsTwd*100)>holdings.length*.005+.000001)throw Error('Incomplete Cathay equity weights');
 return {fundSymbol:c.fundSymbol,sourceId:'cathay.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd,expectedRowCount:holdings.length,announcementDate:null,uploadTimeDisplayed:null,scope:'官方持股權重概覽展開全部股票；持股選擇日期與單位淨值日期一致，股票合計與持股權重、基金資產及單位數交叉核對。產業分布日期不作為持股日期；公開時間未知。'}};
}
function parseCathayAPI(c){
 if(c.fundSymbol!=='00400A'||c.sourceUrl!=='https://www.cathaysite.com.tw/ETF/detail/EEA?tab=etf3')throw Error('Unexpected Cathay API source');
 const p=JSON.parse(c.text),a=p.assets?.result,rows=p.stocks?.result;
 if(p.fundCode!=='EA'||p.queryDate!==c.queryDate||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(c.queryDate)||p.assets?.success!==true||p.stocks?.success!==true||p.assetsAfter?.success!==true||JSON.stringify(a)!==JSON.stringify(p.assetsAfter.result)||a?.preDate!==c.queryDate.replaceAll('-','/'))throw Error('Cathay API dates or complete responses disagree');
 if(!Array.isArray(rows)||!rows.length||rows.length!==c.expectedRowCount)throw Error('Incomplete Cathay API stock array');
 const netAssetsTwd=num(a.fundNav),fundUnits=num(a.fundOutstandingShares),nav=num(a.fundPerNav);
 if(netAssetsTwd<=0||fundUnits<=0||nav<=0||Math.abs(netAssetsTwd/fundUnits-nav)>.005001)throw Error('Cathay API NAV mismatch');
 const holdings=rows.map(r=>{if(!/^\d{4,6}$/.test(r.stockCode??'')||typeof r.stockName!=='string'||!r.stockName.trim())throw Error('Invalid Cathay API stock identity');return {symbol:r.stockCode,name:r.stockName.trim(),shares:num(r.volumn),weightPercent:num(r.weights)};});
 if(new Set(holdings.map(h=>h.symbol)).size!==holdings.length||holdings.some(h=>!Number.isSafeInteger(h.shares)||h.shares<0||h.weightPercent<0||h.weightPercent>100)||holdings.reduce((n,h)=>n+h.weightPercent,0)>100+holdings.length*.005)throw Error('Invalid Cathay API equity rows');
 return {fundSymbol:'00400A',sourceId:'cathay.official.fund_equity',asOf:c.queryDate,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd:null,nav,expectedRowCount:holdings.length,apiQueryDate:c.queryDate,assetsBaselineDate:c.queryDate,validationMethod:'cathay_api_full_equity',announcementDate:null,uploadTimeDisplayed:null,scope:'官方公開API完整股票陣列；查詢日與前後兩次基金資產基準日一致，資產、單位數與NAV核對。股票表本身未另列日期，基準日採同一查詢配對的官方基金資產日；未提供股票資產合計，保留未知，不由權重估造。',apiUrls:c.apiUrls}};
}
