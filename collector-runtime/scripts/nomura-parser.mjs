const names={
 '00980A':'00980A 野村臺灣智慧優選主動式ETF',
 '00985A':'00985A 野村臺灣增強50主動式ETF',
 '00999A':'00999A 野村臺灣策略高息主動式ETF'
};
const need=(text,re)=>{const m=text.match(re);if(!m)throw Error('Missing Nomura field: '+re);return m[1];};
const number=s=>{if(!/^[\d,]+(?:\.\d+)?$/.test(s))throw Error('Invalid Nomura number');return Number(s.replaceAll(',',''));};
const date=s=>{if(!/^\d{4}\/\d{2}\/\d{2}$/.test(s))throw Error('Invalid Nomura date');const out=s.replaceAll('/','-');if(!Number.isFinite(Date.parse(out))||new Date(out).toISOString().slice(0,10)!==out)throw Error('Invalid Nomura date');return out;};

// The product page's readonly data-date belongs to the displayed holdings.
// A PCF effective date can be several days later and must never replace it.
export function parseNomura(c){
 const t=c.text;
 if(!names[c.fundSymbol]||c.sourceUrl!==`https://www.nomurafunds.com.tw/ETFWEB/product-description?fundNo=${c.fundSymbol}&tab=Shareholding`||typeof t!=='string'||!t.startsWith(names[c.fundSymbol]))throw Error('Unexpected Nomura source');
 const asOf=date(need(t,/\n資料日期：(\d{4}\/\d{2}\/\d{2})\n/));
 if(date(c.selectedDate)!==asOf)throw Error('Nomura data dates differ');
 const block=need(t,/股票代號\s+股票名稱\s+股數\s+權重\(%\)\s*\n([\s\S]*?)(?:\n期貨(?:\n|$)|$)/).trim();
 if(block.includes('查看更多'))throw Error('Collapsed Nomura equity table');
 const holdings=block.split('\n').map(line=>{
  const [symbol,name,shares,weight,...extra]=line.split('\t');
  if(extra.length||!/^\d{4,6}$/.test(symbol)||!name?.trim())throw Error('Malformed Nomura equity row');
  const out={symbol,name,shares:number(shares),weightPercent:number(weight)};
  if(!Number.isSafeInteger(out.shares)||out.shares<=0||out.weightPercent<0||out.weightPercent>100)throw Error('Invalid Nomura holding');
  return out;
 });
 if(!Number.isInteger(c.expectedRowCount)||c.expectedRowCount<1||holdings.length!==c.expectedRowCount||new Set(holdings.map(h=>h.symbol)).size!==holdings.length)throw Error('Incomplete or duplicate Nomura equity table');
 const netAssetsTwd=number(need(t,/基金淨值資產價值\s+TWD\$\s*([\d,]+)/));
 const stockAssetsTwd=number(need(t,/基金資產\/其他資產\s+股票\s+TWD\$\s*([\d,]+)/));
 const fundUnits=number(need(t,/基金在外流通單位數\s+([\d,]+)/));
 const nav=number(need(t,/基金每單位淨值\s+([\d.]+)/));
 if(netAssetsTwd<=0||stockAssetsTwd<=0||stockAssetsTwd>netAssetsTwd||fundUnits<=0||Math.abs(netAssetsTwd/fundUnits-nav)>.005001)throw Error('Nomura NAV reconciliation failed');
 if(Math.abs(holdings.reduce((sum,h)=>sum+h.weightPercent,0)-stockAssetsTwd/netAssetsTwd*100)>holdings.length*.005+.000001)throw Error('Nomura equity weights do not reconcile');
 return {fundSymbol:c.fundSymbol,sourceId:'nomura.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd,weightPrecision:2,expectedRowCount:holdings.length,announcementDate:null,uploadTimeDisplayed:null,scope:'官方持股比重頁展開完整股票表；資料日期採唯讀日期欄位並與擷取標頭核對。完整股票權重與股票資產總額、基金單位淨值核對；期貨不混入股票，公開時間未知。'}};
}
