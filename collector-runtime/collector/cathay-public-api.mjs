import {completedMarketTarget} from './run-state.mjs';
import {SourceBlocked} from '../scripts/latest-collectors.mjs';

export async function collectCathayPublicAPI({date,now=new Date(),fetcher=fetch}={}){
 date??=completedMarketTarget(now);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date??''))throw Error('Cathay target date unavailable');
 const urls={assets:'https://cwapi.cathaysite.com.tw/api/ETF/GetETFAssets?FundCode=EA&SearchDate='+date,stocks:'https://cwapi.cathaysite.com.tw/api/ETF/GetETFDetailStockList?FundCode=EA&SearchDate='+date};
 const get=async url=>{const r=await fetcher(url,{headers:{Accept:'application/json'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});if([401,403,429].includes(r.status))throw new SourceBlocked('Cathay public API access restricted');if(!r.ok)throw Error('Cathay API HTTP '+r.status);const json=await r.json();if(json.success!==true||json.result==null)throw Error('Cathay API has no dated complete response');return json;};
 const assets=await get(urls.assets);
 if(assets.result.preDate!==date.replaceAll('-','/'))throw Error('Cathay API returned an older asset baseline');
 const stocks=await get(urls.stocks),assetsAfter=await get(urls.assets);
 if(JSON.stringify(assets.result)!==JSON.stringify(assetsAfter.result))throw Error('Cathay asset baseline changed during capture');
 if(!Array.isArray(stocks.result)||!stocks.result.length)throw Error('Cathay complete stock array missing');
 return {adapter:'cathay',transport:'cathay_public_api',fundSymbol:'00400A',sourceUrl:'https://www.cathaysite.com.tw/ETF/detail/EEA?tab=etf3',queryDate:date,observedOn:new Date(now.getTime()+8*3600000).toISOString().slice(0,10),expectedRowCount:stocks.result.length,text:JSON.stringify({fundCode:'EA',queryDate:date,assets,stocks,assetsAfter}),apiUrls:urls};
}
