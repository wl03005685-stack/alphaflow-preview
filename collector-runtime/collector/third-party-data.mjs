import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join,basename} from 'node:path';
import {parse} from './third-party-00406A/backup-core.mjs';
import {parseGlobalBackup,GLOBAL_BACKUP_SYMBOLS,loadGlobalIdentityHints,crosscheckGlobalBackup} from './third-party-global.mjs';
import {createHash} from 'node:crypto';
import {validateThirdPartyHoldings,THIRD_PARTY_00406A_SOURCE_ID,THIRD_PARTY_00406A_URL,THIRD_PARTY_DATE_RULE} from '../web/third-party-data.js';

export function loadThirdPartyHoldings(root,previous,{now=Date.now()}={}){
 const existing=validateThirdPartyHoldings(previous,{now}),dir=join(root,'state/third-party-00406A');
 const dates=new Map((existing['00406A']?.series??[]).map(s=>[s.asOf,s])),rejected=[];
 for(const file of (existsSync(dir)?readdirSync(dir):[]).filter(f=>f==='latest.json'||/^\d{4}-\d{2}-\d{2}T.*\.json$/.test(f)&&!f.endsWith('.rejected.json')).sort()){
  try{
   const report=JSON.parse(readFileSync(join(dir,file),'utf8'));
   if(!['collected_for_review','collected_for_backup'].includes(report.status))continue;
   if(report.fundSymbol!=='00406A'||report.source!=='zdsetf.com'||report.sourceUrl!==THIRD_PARTY_00406A_URL||report.fundUnits!==null||report.netAssetsTwd!==null)throw Error('source or fund totals');
   if(typeof report.rawFile!=='string'||basename(report.rawFile)!==report.rawFile||!report.rawFile.endsWith('.html'))throw Error('missing raw evidence');
   const retrievedAt=report.retrievedAt??report.checkedAt;
   // Reparse the original complete page rather than trusting a saved row count.
   const parsed=parse(readFileSync(join(dir,report.rawFile),'utf8'),{now:retrievedAt});
   const ordered=rows=>rows.map(h=>({symbol:h.symbol,name:h.name,shares:h.shares,weightPercent:h.weightPercent})).sort((a,b)=>a.symbol.localeCompare(b.symbol));
   if(parsed.sha256!==report.sha256||parsed.sourceDisplayedDate!==report.sourceDisplayedDate||(report.provisionalHoldingsAsOf!==undefined&&parsed.provisionalHoldingsAsOf!==report.provisionalHoldingsAsOf)||JSON.stringify(ordered(parsed.holdings))!==JSON.stringify(ordered(report.holdings)))throw Error('raw evidence differs from parsed report');
   const s={asOf:parsed.provisionalHoldingsAsOf,provisionalAsOf:parsed.provisionalHoldingsAsOf,sourceDisplayedDate:parsed.sourceDisplayedDate,retrievedAt,dateConfidence:'user_authorized_provisional',dateRule:THIRD_PARTY_DATE_RULE,dateRuleConfirmedBySource:false,dateStatus:report.dateStatus,calendarReview:parsed.calendarReview,rowCount:parsed.holdings.length,holdings:parsed.holdings,fundUnits:null,netAssetsTwd:null,sha256:parsed.sha256,contentMatchesOfficialDates:report.contentMatchesOfficialDates??[]};
   const group={schemaVersion:1,fundSymbol:'00406A',sourceId:THIRD_PARTY_00406A_SOURCE_ID,source:'zdsetf.com',sourceUrl:THIRD_PARTY_00406A_URL,coverage:'full_equity',sharesBasis:'actual_shares',series:[s]};
   const valid=validateThirdPartyHoldings({'00406A':group},{now})['00406A'].series[0],prior=dates.get(valid.asOf);
   if(!prior||Date.parse(valid.retrievedAt)>Date.parse(prior.retrievedAt))dates.set(valid.asOf,valid);
  }catch(error){rejected.push({file,reason:error.message});}
 }
 const holdings={...existing};
 if(dates.size)holdings['00406A']={schemaVersion:1,fundSymbol:'00406A',sourceId:THIRD_PARTY_00406A_SOURCE_ID,source:'zdsetf.com',sourceUrl:THIRD_PARTY_00406A_URL,coverage:'full_equity',sharesBasis:'actual_shares',series:[...dates.values()]};
 for(const symbol of GLOBAL_BACKUP_SYMBOLS){
  const globalDir=join(root,'state/third-party-global',symbol),series=new Map((existing[symbol]?.series??[]).map(s=>[s.asOf,s])),identityHints=loadGlobalIdentityHints(root,symbol);
  for(const file of (existsSync(globalDir)?readdirSync(globalDir):[]).filter(f=>f==='latest.json'||/^\d{4}-\d{2}-\d{2}T[\dZ-]+(?:\.report)?\.json$/.test(f)).sort()){
   try{
    let input=JSON.parse(readFileSync(join(globalDir,file),'utf8'));
    if(file.endsWith('.report.json')){
     if(input.status!=='failed'||input.errorCode!=='UNKNOWN_MARKET'||input.httpStatus!==200)continue;
     if(typeof input.rawFile!=='string'||basename(input.rawFile)!==input.rawFile||!input.rawFile.endsWith('.html'))throw Error('Invalid failed response evidence path');
     const raw=readFileSync(join(globalDir,input.rawFile),'utf8');if(createHash('sha256').update(raw).digest('hex')!==input.sha256)throw Error('Failed response raw hash mismatch');
     input=parseGlobalBackup(raw,{symbol,retrievedAt:input.retrievedAt,identityHints});crosscheckGlobalBackup(root,symbol,input);
    }
    const saved=validateThirdPartyHoldings({[symbol]:input},{now})[symbol];
    if(saved.series.length!==1)throw Error('expected one captured source response');
    const row=saved.series[0],rawFile=new Date(row.retrievedAt).toISOString().replace(/[:.]/g,'-')+'.html';
    const reparsed=validateThirdPartyHoldings({[symbol]:parseGlobalBackup(readFileSync(join(globalDir,rawFile),'utf8'),{symbol,retrievedAt:row.retrievedAt,identityHints})},{now})[symbol];
    if(JSON.stringify(saved)!==JSON.stringify(reparsed))throw Error('raw evidence differs from parsed global report');
    const previous=series.get(row.asOf);
    if(!previous||Date.parse(row.retrievedAt)>Date.parse(previous.retrievedAt))series.set(row.asOf,row);
   }catch(error){rejected.push({fundSymbol:symbol,file,reason:error.message});}
  }
  if(series.size)holdings[symbol]={schemaVersion:1,fundSymbol:symbol,sourceId:THIRD_PARTY_00406A_SOURCE_ID,source:'zdsetf.com',sourceUrl:`https://zdsetf.com/etf/${symbol}`,coverage:'full_equity',sharesBasis:'actual_shares',series:[...series.values()]};
 }
 return {holdings:validateThirdPartyHoldings(holdings,{now}),rejected};
}
