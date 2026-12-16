import {createHash} from 'node:crypto';
import {parseCathay} from './cathay-parser.mjs';
import {parseNomura} from './nomura-parser.mjs';
import {validateSnapshot} from '../server/engine.mjs';
const number=s=>{if(!/^[\d,]+(?:\.\d+)?$/.test(s))throw Error('Invalid issuer number');return Number(s.replaceAll(',',''));};
const need=(text,pattern)=>{const m=text.match(pattern);if(!m)throw Error('Missing issuer field: '+pattern);return m[1];};
const iso=s=>{const a=s.split('/');if(a[0].length===3)a[0]=String(Number(a[0])+1911);const out=a.join('-');if(new Date(out).toISOString().slice(0,10)!==out)throw Error('Invalid issuer date');return out;};
export function parseIssuer(c){
 const t=c.text;let s,block;
 if(c.adapter==='nomura'){s=parseNomura(c);
 }else if(c.adapter==='cathay'){s=parseCathay(c);
 }else if(c.adapter==='sinopac'){
  if(c.fundSymbol!=='00410A'||c.sourceUrl!=='https://sitc.sinopac.com/SinopacEtfs/Etfs/SinglePcf/00410A')throw Error('Unexpected source');
  const pcfApplicableDate=iso(need(t,/永豐台灣科技趨勢主動式ETF（證劵代碼：00410A）(\d{4}\/\d{2}\/\d{2})/)),asOf=iso(need(t,/資料日期：(\d{4}\/\d{2}\/\d{2})/));
  for(const field of ['基金淨資產價值','已發行受益權單位總數','每受益權單位淨資產價值','每基數實際申購總價金','每基數申購總價金差異額'])if(iso(need(t,new RegExp('(\\d{4}/\\d{2}/\\d{2})\\s*'+field)))!==asOf)throw Error('Mixed baseline dates');
  if(pcfApplicableDate<asOf)throw Error('Invalid PCF date');
  block=need(t,/證券代碼\t證券名稱\t股數\t佔基金淨資產之權重\(%\)\n([\s\S]*?)\n\s*註：/);
  const holdings=block.trim().split('\n').map(l=>{const [symbol,name,shares,weight,...extra]=l.split('\t');if(extra.length||!/^\d{4,6}$/.test(symbol)||!name)throw Error('Malformed equity row');return {symbol,name,shares:number(shares),weightPercent:number(weight)};});
  if(!Number.isInteger(c.expectedRowCount)||c.expectedRowCount<1||holdings.length!==c.expectedRowCount)throw Error('Incomplete equity table');
  const assets=need(t,/基金資產\n([\s\S]*?)\n股票\n/),netAssetsTwd=number(need(assets,/基金淨資產價值\(元\)\tNT\$\s*([\d,]+)/)),fundUnits=number(need(assets,/基金在外流通單位數\t([\d,]+)/)),nav=number(need(assets,/基金每單位淨值\(元\)\tNT\$\s*([\d.]+)/));
  if(netAssetsTwd!==number(need(t,/\d{4}\/\d{2}\/\d{2}\s*基金淨資產價值\(元\)\s*NT\$\s*([\d,]+)/))||fundUnits!==number(need(t,/\d{4}\/\d{2}\/\d{2}\s*已發行受益權單位總數\s*([\d,]+)/))||nav!==number(need(t,/\d{4}\/\d{2}\/\d{2}\s*每受益權單位淨資產價值\(元\)\s*NT\$\s*([\d.]+)/))||Math.abs(netAssetsTwd/fundUnits-nav)>.005001)throw Error('Sinopac NAV reconciliation failed');
  s={fundSymbol:c.fundSymbol,sourceId:'sinopac.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd:null,validationMethod:'sinopac_equity_table',expectedRowCount:c.expectedRowCount,announcementDate:null,pcfApplicableDate,uploadTimeDisplayed:null,scope:'官方完整股票表與畫面實際列數核對；五處基準日期一致，兩處基金資產、單位數及單位淨值核對。官網未提供股票資產合計，無法獨立核對權重加總；公開時間未知。'}};
 }else if(c.adapter==='first'){
  const fund={'00408A':['183','第一金台股趨勢優股息主動式ETF基金'],'00994A':['182','第一金台股趨勢優選主動式ETF基金']}[c.fundSymbol];
  if(!fund||c.sourceUrl!==`https://www.fsitc.com.tw/FundDetail.aspx?ID=${fund[0]}#TabLinkdivEditTab9`||!t.startsWith(fund[1]+'\n'))throw Error('Unexpected source');
  const asOf=iso(need(t,/(\d{4}-\d{2}-\d{2}) 每基數實際申購總價金/).replaceAll('-','/'));
  if(asOf!==need(t,/(\d{4}-\d{2}-\d{2}) 每基數申購總價金差額/))throw Error('Mixed baseline dates');
  const pcfApplicableDate=iso(c.queryDate.replaceAll('-','/'));if(pcfApplicableDate<asOf)throw Error('Invalid PCF date');
  block=need(t,/股票代號\t股票名稱\t持股權重\t股數\n([\s\S]*?)\n其他資產/);
  const holdings=block.trim().split('\n').map(l=>{const [symbol,name,weight,shares,...extra]=l.split('\t');if(extra.length||!/^\d{4,6}$/.test(symbol)||!name)throw Error('Malformed equity row');return {symbol,name,shares:number(shares),weightPercent:number(weight)};});
  const netAssetsTwd=number(need(t,/基金淨資產價值\(元\)\tTWD ([\d,]+)/)),fundUnits=number(need(t,/已發行受益權單位總數-台幣交易\t([\d,]+)/)),nav=number(need(t,/每受益權單位淨資產價值\(元\)-台幣交易\t([\d.]+)/)),equityWeightPercent=number(need(t,/項目\t權重\n股票\t([\d.]+)%/));
  if(Math.abs(netAssetsTwd/fundUnits-nav)>.005001||Math.abs(holdings.reduce((a,r)=>a+r.weightPercent,0)-equityWeightPercent)>holdings.length*.005+.005001)throw Error('First reconciliation failed');
  s={fundSymbol:c.fundSymbol,sourceId:'first.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd:null,equityWeightPercent,weightPrecision:2,validationMethod:'first_equity_weight_total',expectedRowCount:holdings.length,announcementDate:null,pcfApplicableDate,uploadTimeDisplayed:null,scope:'官方申購買回清單完整基金股票表；權重與股票合計及基金單位淨值核對。兩處申購價金基準日一致；清單適用日另存，公開時間未知。'}};
 }else if(c.adapter==='kgi'){
  if(c.fundSymbol!=='00407A'||c.sourceUrl!=='https://www.kgifund.com.tw/Fund/Detail?fundID=J024'||!t.includes('(00407A 主動凱基台灣)')||t.includes('看更多'))throw Error('Unexpected or collapsed source');
  const asOf=iso(need(t,/持股比重\s*\((\d{4}\/\d{2}\/\d{2})\)/));
  block=need(t,/股票代號\t股票名稱\t股數\t權重\(%\)\n([\s\S]*?)\n基本資料/);
  const holdings=block.trim().split('\n').map(l=>{const [symbol,name,shares,weight,...extra]=l.split('\t');if(extra.length||!/^\d{4,6}$/.test(symbol)||!name)throw Error('Malformed equity row');return {symbol,name,shares:number(shares),weightPercent:number(weight)};});
  const netAssetsTwd=number(need(t,/基金淨值資產價值\s*TWD\$([\d,]+)/)),stockAssetsTwd=number(need(t,/股票\s*TWD\$([\d,]+)/)),fundUnits=number(need(t,/基金在外流通單位數\s*([\d,]+)/)),nav=number(need(t,/基金每單位淨值\s*([\d.]+)/));
  if(Math.abs(netAssetsTwd/fundUnits-nav)>.005001||Math.abs(holdings.reduce((a,r)=>a+r.weightPercent,0)-stockAssetsTwd/netAssetsTwd*100)>holdings.length*.005+.000001)throw Error('KGI reconciliation failed');
  s={fundSymbol:c.fundSymbol,sourceId:'kgi.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd,expectedRowCount:holdings.length,announcementDate:null,uploadTimeDisplayed:null,scope:'官方持股表逐次展開至無看更多；股票權重與資產總額、基金單位淨值核對。日期採持股比重日；公開時間未知。'}};
 }else if(c.adapter==='mega'){
  if(c.fundSymbol!=='00996A'||c.sourceUrl!=='https://www.megafunds.com.tw/MEGA/etf/etf_product.aspx?id=23'||!t.includes('00996A TT Equity')||!t.includes('兆豐台灣豐收主動式ETF基金')||t.includes('看更多'))throw Error('Unexpected or collapsed source');
  const asOf=iso(need(t,/資料來源：兆豐投信，(\d{4}\/\d{2}\/\d{2})/));
  block=need(t,/股票代號\n股票名稱\n股數\n持股權重\n([\s\S]*?)\n收回/);
  const cells=block.trim().split('\n'),holdings=[];if(cells.length%4)throw Error('Malformed equity table');
  for(let i=0;i<cells.length;i+=4){const [symbol,name,shares,weight]=cells.slice(i,i+4);if(!/^\d{4,6}$/.test(symbol)||!weight.endsWith(' %'))throw Error('Malformed equity row');holdings.push({symbol,name,shares:number(shares),weightPercent:number(weight.slice(0,-2))});}
  const netAssetsTwd=number(need(t,/淨資產價值\n([\d,]+)/)),stockAssetsTwd=number(need(t,/股票 \( [\d.]+% \)\nTWD\$ ([\d,]+)/)),fundUnits=number(need(t,/在外流通單位數\n([\d,]+)/)),nav=number(need(t,/每單位淨值\n([\d.]+)/));
  if(Math.abs(netAssetsTwd/fundUnits-nav)>.005001||Math.abs(holdings.reduce((a,r)=>a+r.weightPercent,0)-stockAssetsTwd/netAssetsTwd*100)>holdings.length*.005+.000001)throw Error('Mega reconciliation failed');
  s={fundSymbol:c.fundSymbol,sourceId:'mega.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd,expectedRowCount:holdings.length,announcementDate:null,uploadTimeDisplayed:null,scope:'官方基金配置展開至收回狀態；完整股票權重與股票資產總額及基金淨資產核對，單位淨值核對。日期採持股資料來源日；公開時間未知。'}};
 }else if(c.adapter==='taishin'){
  if(c.fundSymbol!=='00987A'||c.sourceUrl!=='https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00987A'||!t.startsWith('台新台灣優勢成長主動式ETF基金 (00987A)'))throw Error('Unexpected source');
  const date=s=>iso(s.split('/').map((v,i)=>i?v.padStart(2,'0'):v).join('/'));
  const asOf=date(need(t,/(\d{4}\/\d{1,2}\/\d{1,2})每基數實際申購總價金/));
  if(asOf!==date(need(t,/(\d{4}\/\d{1,2}\/\d{1,2})每基數申購總價金差額/)))throw Error('Taishin baseline dates differ');
  const pcfApplicableDate=iso(c.queryDate);if(pcfApplicableDate<asOf)throw Error('Invalid PCF date');
  block=need(t,/代號\t名稱\t股數\t持股權重\n([\s\S]*?)\n股票合計\t/);
  const holdings=block.trim().split('\n').map(l=>{const [code,name,shares,weight,...extra]=l.split('\t');if(extra.length||!/^\d{4,6} TT$/.test(code)||!weight?.endsWith('%'))throw Error('Malformed equity table');return {symbol:code.slice(0,-3),name,shares:number(shares),weightPercent:number(weight.slice(0,-1))};});
  const equityWeightPercent=number(need(t,/股票合計\t([\d.]+)%/)),netAssetsTwd=number(need(t,/基金淨資產價值\(元\)\tTWD ([\d,]+)/)),fundUnits=number(need(t,/已發行受益權單位總數\t([\d,]+)/)),nav=number(need(t,/每受益權單位淨資產價值\(元\)\tTWD ([\d.]+)/));
  if(Math.abs(netAssetsTwd/fundUnits-nav)>.005001||Math.abs(holdings.reduce((a,r)=>a+r.weightPercent,0)-equityWeightPercent)>holdings.length*.00005+.000051)throw Error('Taishin reconciliation failed');
  s={fundSymbol:c.fundSymbol,sourceId:'taishin.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd:null,equityWeightPercent,weightPrecision:4,validationMethod:'taishin_equity_weight_total',expectedRowCount:holdings.length,announcementDate:null,pcfApplicableDate,uploadTimeDisplayed:null,scope:'官方投資組合完整股票表；股票權重按四位小數與合計核對，基金資產與單位淨值核對。兩處申購價金基準日一致；清單適用日另存，公開時間未知。'}};
 }else if(c.adapter==='ctbc'){
  const ctbc={'00406A':['00682450','中國信託台灣收益成長主動式ETF基金'],'00995A':['00653201','中國信託台灣卓越成長主動式ETF基金']}[c.fundSymbol];
  if(!ctbc||c.sourceUrl!==`https://www.ctbcinvestments.com.tw/Etf/${ctbc[0]}/Combination`||!t.includes(c.fundSymbol+' '+ctbc[1]))throw Error('Unexpected source');
  if(t.includes('看更多'))throw Error('Collapsed equity table');
  const asOf=iso(need(t,/基金資產 \(資料日期：(\d{4}\/\d{2}\/\d{2})\)/));
  block=need(t,/\n股票\n([\s\S]*?)\n(?:顯示更少\n)?股票合計\n/);
  const labels=['序號','股票代碼','中文名稱','英文名稱','股數','權重(%)'];
  let cells=block.trim().split('\n');const holdings=[];
  if(cells.slice(0,6).join('|')===labels.join('|'))cells=cells.slice(6);
  else {if(cells.length%12||cells.some((v,i)=>i%2===0&&v!==labels[(i/2)%6]))throw Error('Malformed mobile equity table');cells=cells.filter((v,i)=>i%2===1);}
  if(!cells.length||cells.length%6)throw Error('Malformed equity table');
  for(let i=0;i<cells.length;i+=6){const [index,symbol,name,english,shares,weight]=cells.slice(i,i+6);if(Number(index)!==i/6+1||!/^\d{4,6}$/.test(symbol)||!name||!english)throw Error('Malformed equity row');holdings.push({symbol,name,shares:number(shares),weightPercent:number(weight)});}
  const equityWeightPercent=number(need(t,/股票合計\n([\d.]+)/)),netAssetsTwd=number(need(t,/基金資產總淨值\(台幣\)\nNTD ([\d,]+)/)),fundUnits=number(need(t,/基金在外流通單位數\n([\d,]+)/));
  const nav=number(need(t,/基金每單位淨值\(台幣\)\nNTD ([\d.]+)/));
  if(Math.abs(netAssetsTwd/fundUnits-nav)>.005001||equityWeightPercent<=0||equityWeightPercent>100||Math.abs(holdings.reduce((n,r)=>n+r.weightPercent,0)-equityWeightPercent)>holdings.length*.005+.005001)throw Error('CTBC reconciliation failed');
  s={fundSymbol:c.fundSymbol,sourceId:'ctbc.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd:null,equityWeightPercent,validationMethod:'ctbc_equity_weight_total',expectedRowCount:holdings.length,announcementDate:null,uploadTimeDisplayed:null,scope:'官方投資組合展開完整股票表；序號連續、逐股權重與股票合計及基金淨值核對。日期採基金資產資料日期；期貨、選擇權及保證金未混入股票。公開時間未知。'}};
 }else if(c.adapter==='fuhhwa'){
  if(c.fundSymbol!=='00991A'||c.sourceUrl!=='https://www.fhtrust.com.tw/ETF/etf_detail/ETF23#stockhold'||!t.includes('\n00991A 主動復華未來50\n')||!t.includes('復華台灣未來50主動式ETF基金'))throw Error('Unexpected source');
  if(t.includes('展開更多'))throw Error('Collapsed equity table');
  const asOf=iso(need(t,/\(日期：(\d{4}\/\d{2}\/\d{2})\)/));
  if(iso(need(t,/(\d{4}\/\d{2}\/\d{2}) 參考匯率/))!==asOf)throw Error('Fuhhwa asset dates differ');
  const netAssetsTwd=number(need(t,/基金資產淨值\s+NTD\s+([\d,]+)/)),stockAssetsTwd=number(need(t,/股票\n合計\s+NTD\s+([\d,]+)/));
  if(number(need(t,/股票\t([\d,]+)\t/))!==stockAssetsTwd)throw Error('Equity totals differ');
  block=need(t,/證券代號\s+證券名稱\t股數\t金額\t權重\s*\(%\)\s+([\s\S]*?)(?:\n(?:期貨|其他資產)(?:\n|$)|\n\s*\d{4}\/\d{2}\/\d{2} 參考匯率)/);
  let sum=0;const holdings=block.trim().split('\n').map(l=>{const [symbol,name,shares,amount,weight,...extra]=l.split('\t');if(extra.length||!/^\d{4,6}$/.test(symbol)||!weight?.endsWith('%'))throw Error('Malformed equity table');const value=number(amount),weightPercent=number(weight.slice(0,-1));sum+=value;if(Math.abs(weightPercent-value/netAssetsTwd*100)>.000501)throw Error('Equity row weight does not reconcile');return {symbol,name,shares:number(shares),weightPercent};});
  if(sum!==stockAssetsTwd)throw Error('Equity amounts do not reconcile');
  const fundUnits=number(need(t,/基金在外流通單位數\s+([\d,]+)/)),nav=number(need(t,/基金每單位淨值\s+NTD\s+([\d.]+)/));
  if(Math.abs(netAssetsTwd/fundUnits-nav)>.005001)throw Error('Fund NAV does not reconcile');
  s={fundSymbol:c.fundSymbol,sourceId:'fuhhwa.official.fund_equity',asOf,fundUnits,holdings,observation:{netAssetsTwd,stockAssetsTwd,expectedRowCount:holdings.length,weightPrecision:3,announcementDate:null,uploadTimeDisplayed:null,scope:'基金資產分頁展開完整股票表；逐股金額加總等於官方股票合計，逐股權重按三位小數與基金淨資產核對。日期依資產日期並與參考匯率日核對；不是每申購基數籃子。公開時間未知。'}};
 }else if(c.adapter==='allianz'){
  const title={'00993A':'00993A 安聯台灣主動式ETF','00984A':'00984A 安聯台灣高息成長主動式ETF'}[c.fundSymbol];
  if(!title||c.sourceUrl!=='https://etf.allianzgi.com.tw/list-trade'||!t.startsWith(title))throw Error('Unexpected source');
  if(t.includes('顯示更多'))throw Error('Collapsed equity table');
  const asOf=iso(need(t,/\((\d{4}\/\d{2}\/\d{2})\)每受益權單位淨資產價值/));
  for(const label of ['每基數實際申購總價金','每基數申購總價金差異額'])if(iso(need(t,new RegExp('\\((\\d{4}/\\d{2}/\\d{2})\\)'+label)))!==asOf)throw Error('Allianz baseline dates differ');
  const pcfApplicableDate=iso(need(t,/(\d{4}\/\d{2}\/\d{2}) 現金申購買回清單公告/));
  if(pcfApplicableDate<asOf)throw Error('Invalid PCF date');
  const equityWeightPercent=number(need(t,/股票\s*\(([\d.]+)%\)/));
  block=need(t,/序號\t股票代號\t股票名稱\t股數\t權重\(%\)\n([\s\S]*?)(?:\n期貨(?:\n|$)|$)/);
  // Some issuer responses render both responsive tables. Require exact agreement.
  const mobileStart=block.search(/\n1 \d{4,6}\n股票名稱 /);let mobile=null;
  if(mobileStart>=0){mobile=block.slice(mobileStart).trim();block=block.slice(0,mobileStart);}
  const cells=block.split(/\s*\n\s*|\t/).map(x=>x.trim()).filter(Boolean),holdings=[];
  if(!cells.length||cells.length%5)throw Error('Malformed equity table');
  for(let i=0;i<cells.length;i+=5){const [index,symbol,name,shares,weight]=cells.slice(i,i+5);if(Number(index)!==i/5+1||!/^\d{4,6}$/.test(symbol)||!weight.endsWith('%'))throw Error('Malformed equity row');holdings.push({symbol,name,shares:number(shares),weightPercent:number(weight.slice(0,-1))});}
  if(mobile!==null){const lines=mobile.split('\n');if(lines.length!==holdings.length*4)throw Error('Responsive equity tables differ');holdings.forEach((h,i)=>{const row=lines.slice(i*4,i*4+4);if(row[0]!==`${i+1} ${h.symbol}`||row[1]!==`股票名稱 ${h.name}`||number(row[2].replace(/^股數 /,''))!==h.shares||number(row[3].replace(/^權重\(%\) /,'').replace(/%$/,''))!==h.weightPercent)throw Error('Responsive equity tables differ');});}
  const sum=holdings.reduce((n,r)=>n+r.weightPercent,0);
  if(equityWeightPercent<=0||equityWeightPercent>100||Math.abs(sum-equityWeightPercent)>holdings.length*.005+.005001)throw Error('Equity weights do not reconcile');
  s={fundSymbol:c.fundSymbol,sourceId:'allianz.official.fund_equity',asOf,fundUnits:number(need(t,/已發行總受益權單位\s*([\d,]+)/)),holdings,observation:{netAssetsTwd:number(need(t,/基金淨值資產價值\(元\)\s*TWD\$\s*([\d,]+)/)),stockAssetsTwd:null,equityWeightPercent,validationMethod:'issuer_equity_weight_total',expectedRowCount:holdings.length,announcementDate:null,pcfApplicableDate,uploadTimeDisplayed:null,scope:'展開整體基金股票表，逐股權重與官方股票比重按顯示精度核對；三處淨值與申購價金基準日一致。清單適用日另存，不能當成實際發布日；期貨不混入股票。'}};
 }else if(c.adapter==='capital'){
  const id={'00982A':'399','00992A':'500','00415A':'504'}[c.fundSymbol];
  if(!id||c.sourceUrl!==`https://www.capitalfund.com.tw/etf/product/detail/${id}/buyback`)throw Error('Unexpected source');
  const asOf=need(t,/(\d{4}-\d{2}-\d{2})\n每基數申購總價金差額/);
  if(need(t,/(\d{4}-\d{2}-\d{2})\n每基數實際申購總價金/)!==asOf||iso(need(t,/\((\d{4}\/\d{2}\/\d{2})\)\n股票/))!==asOf)throw Error('Capital baseline dates differ');
  block=need(t,/股票代號\n股票名稱\n持股權重\(%\)\n股數\n([\s\S]*?)\n收合\n/);
  const lines=block.trim().split('\n');if(lines.length%4)throw Error('Malformed equity table');const holdings=[];
  for(let i=0;i<lines.length;i+=4){const [symbol,name,weight,shares]=lines.slice(i,i+4);if(!/^\d{4,6}$/.test(symbol)||!weight.endsWith('%'))throw Error('Malformed equity row');holdings.push({symbol,name,weightPercent:number(weight.slice(0,-1)),shares:number(shares)});}
  s={fundSymbol:c.fundSymbol,sourceId:'capital.official.fund_equity',asOf,fundUnits:number(need(t,/已發行受益權單位總數-台幣交易\n([\d,]+)/)),holdings,observation:{netAssetsTwd:number(need(t,/基金淨資產價值\(元\)\nTWD\n([\d,]+)/)),stockAssetsTwd:null,validationMethod:'issuer_equity_table',expectedRowCount:holdings.length,announcementDate:iso(c.queryDate),uploadTimeDisplayed:null,scope:'申購買回公告展開全部股票；基準日核對兩處實際申贖價金日期與匯率日一致。公告查詢日分開保留；未另取得股票總額。'}};
 }else if(c.adapter==='fubon'){
  const u=new URL(c.sourceUrl);if(u.origin!=='https://websys.fsit.com.tw'||u.pathname!=='/FubonETF/Trade/Assets.aspx'||u.searchParams.get('stkId')!=='00405A'||!t.startsWith('00405A '))throw Error('Unexpected source');
  const asOf=iso(need(t,/資料日期：(\d{4}\/\d{2}\/\d{2})/));
  block=need(t,/股票代碼\t股票名稱\t股數\t金額\t權重\(%\)\n([\s\S]*?)\n股票合計/);
  const total=number(need(t,/股票合計\t\t\t([\d,]+)/));let sum=0;
  const holdings=block.trim().split('\n').map(l=>{const [symbol,name,shares,amount,weight,...extra]=l.split('\t');if(extra.length||weight==null)throw Error('Malformed equity table');sum+=number(amount);return {symbol,name,shares:number(shares),weightPercent:number(weight)};});
  if(sum!==total)throw Error('Equity amounts do not reconcile');
  s={fundSymbol:'00405A',sourceId:'fubon.official.fund_equity',asOf,fundUnits:number(need(t,/基金在外流通單位數\(單位\)\s+([\d,]+)/)),holdings,observation:{netAssetsTwd:number(need(t,/基金淨資產\(新台幣\)\s+([\d,]+)/)),stockAssetsTwd:total,expectedRowCount:holdings.length,scope:'基金資產頁完整股票表，逐股金額加總與官方股票合計一致；日期依頁面資料日期。',announcementDate:null,uploadTimeDisplayed:null}};
 }else if(c.adapter==='yuanta'){
  if(c.requestedAnnouncement!==undefined&&c.requestedAnnouncement!==need(t,/公告日期：\s*(\d{4}\/\d{2}\/\d{2})/))throw Error('Requested announcement differs from displayed announcement');
  if(c.sourceUrl!=='https://www.yuantaetfs.com/tradeInfo/pcf/00990A')throw Error('Unexpected source');
  block=need(t,/基金權重-股票\n([\s\S]*?)\n\s*(?:收合|展開)\n匯率/);
  const asOf=iso(need(block,/交易日期:\s*(\d{4}\/\d{2}\/\d{2})/));
  const assets=t.slice(t.indexOf('基金資產'));
  if(iso(need(assets,/交易日期:\s*(\d{4}\/\d{2}\/\d{2})/))!==asOf)throw Error('Asset and holdings dates differ');
  const regions=need(t,/投資區域\n([\s\S]*?)\n基金權重-股票\n/);
  const expected=[...regions.matchAll(/^[^\t\n]+\t[\d.]+\t(\d+)$/gm)].reduce((a,m)=>a+Number(m[1]),0);
  s={fundSymbol:'00990A',sourceId:'yuanta.official.fund_equity',asOf,fundUnits:number(need(assets,/已發行受益權單位總數\s*\n\s*([\d,]+)/)),observation:{netAssetsTwd:number(need(assets,/基金淨資產價值\s*\n\s*NTD \$([\d,.]+)/)),stockAssetsTwd:number(need(assets,/\n股票\s*\n\s*NTD \$([\d,.]+)/)),expectedRowCount:expected,announcementDate:iso(need(t,/公告日期：(\d{4}\/\d{2}\/\d{2})/)),uploadTimeDisplayed:need(t,/上傳時間：([^\n]+)/),scope:'展開基金權重-股票全部資料，筆數與各投資區域合計一致；基金資產日期與股票日期一致。'}};
  s.holdings=block.split('\n').filter(l=>l.split('\t').length===4&&!l.startsWith('商品代碼')).map(l=>{const [symbol,name,shares,weight]=l.split('\t');return {symbol,name,shares:number(shares),weightPercent:number(weight)};});
  if(s.holdings.length!==expected||expected<1)throw Error('Collapsed or incomplete equity table');
 }else if(c.adapter==='ezmoney'){
  if(c.sourceUrl!=='https://www.ezmoney.com.tw/ETF/Transaction/PCF'||!['00981A','00403A','00988A'].includes(c.fundSymbol)||!t.includes('股票代號:'+c.fundSymbol))throw Error('Unexpected source');
  const asOf=iso(need(t,/(\d{3}\/\d{2}\/\d{2}) 每受益權單位淨資產價值/));
  block=need(t,/股票代號\t股票名稱\t股數\t持股權重\n([\s\S]*)$/);
  s={fundSymbol:c.fundSymbol,sourceId:'ezmoney.official.fund_equity',asOf,fundUnits:number(need(t,/已發行受益權單位總數\t([\d,]+)/)),observation:{netAssetsTwd:number(need(t,/基金淨資產價值\(元\)\tNTD ([\d,]+)/)),stockAssetsTwd:null,validationMethod:'issuer_equity_table',announcementDate:iso(need(t,/(\d{3}\/\d{2}\/\d{2}) 申購買回清單公告/)),uploadTimeDisplayed:need(t,/上傳時間:\s*([^\n]+)/),scope:'現金申贖公告的整體基金股票表（不是每申購基數籃子）。日期依基金淨值基準日。保留完整股票表；歷史日期未另取得股票資產總額核對。'}};
  s.holdings=block.replace(/\n\s*收合部份▲\s*$/, '').trim().split('\n').map(l=>{const [symbol,name,shares,weight,...extra]=l.split('\t');if(extra.length||!weight?.endsWith('%'))throw Error('Malformed equity table');return {symbol,name,shares:number(shares),weightPercent:number(weight.slice(0,-1))};});
  s.observation.expectedRowCount=s.holdings.length;
 }else throw Error('Unknown adapter');
 const out={schemaVersion:1,...s,sourceUrl:c.sourceUrl,publishedAt:null,dataKind:'real',coverage:'full_equity',sharesBasis:'actual_shares',rowCount:s.holdings.length,observation:{...s.observation,observedOn:c.observedOn,captureSha256:createHash('sha256').update(t).digest('hex'),corporateActions:'unknown'}};
 validateSnapshot(out);if(out.asOf>c.observedOn)throw Error('Future holdings');return out;
}
