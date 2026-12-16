// Deterministic visible-page operations. No model, private endpoints or credentials.
// Accepts either the supported Browser Tab or the standalone runner's Page adapter.
import {collectEzmoney,collectFubonVisible,collectCapitalVisible,collectYuantaVisible} from './browser-collectors.mjs';
export const SOURCES={
 '00980A':{adapter:'nomura',url:'https://www.nomurafunds.com.tw/ETFWEB/product-description?fundNo=00980A&tab=Shareholding'},
 '00985A':{adapter:'nomura',url:'https://www.nomurafunds.com.tw/ETFWEB/product-description?fundNo=00985A&tab=Shareholding'},
 '00999A':{adapter:'nomura',url:'https://www.nomurafunds.com.tw/ETFWEB/product-description?fundNo=00999A&tab=Shareholding'},
 '00400A':{adapter:'cathay',url:'https://www.cathaysite.com.tw/ETF/detail/EEA?tab=etf3'},
 '00410A':{adapter:'sinopac',url:'https://sitc.sinopac.com/SinopacEtfs/Etfs/SinglePcf/00410A'},
 '00408A':{adapter:'first',title:'第一金台股趨勢優股息主動式ETF基金',url:'https://www.fsitc.com.tw/FundDetail.aspx?ID=183'},
 '00994A':{adapter:'first',title:'第一金台股趨勢優選主動式ETF基金',url:'https://www.fsitc.com.tw/FundDetail.aspx?ID=182'},
 '00407A':{adapter:'kgi',url:'https://www.kgifund.com.tw/Fund/Detail?fundID=J024'},
 '00996A':{adapter:'mega',url:'https://www.megafunds.com.tw/MEGA/etf/etf_product.aspx?id=23'},
 '00987A':{adapter:'taishin',url:'https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00987A'},
 '00995A':{adapter:'ctbc',url:'https://www.ctbcinvestments.com.tw/Etf/00653201/Info'},
 '00984A':{adapter:'allianz',label:'00984A 主動安聯台灣高息',title:'00984A 安聯台灣高息成長主動式ETF',url:'https://etf.allianzgi.com.tw/list-trade'},
 '00406A':{adapter:'ctbc',url:'https://www.ctbcinvestments.com.tw/Etf/00682450/Info'},
 '00991A':{adapter:'fuhhwa',url:'https://www.fhtrust.com.tw/ETF/etf_detail/ETF23'},
 '00993A':{adapter:'allianz',url:'https://etf.allianzgi.com.tw/list-trade'},
 '00981A':{adapter:'ezmoney',label:'00981A 主動統一台股增長',title:'統一台股增長主動式ETF基金',url:'https://www.ezmoney.com.tw/ETF/Transaction/PCF'},
 '00403A':{adapter:'ezmoney',label:'00403A 主動統一升級50',title:'統一台股升級50主動式ETF基金',url:'https://www.ezmoney.com.tw/ETF/Transaction/PCF'},
 '00988A':{adapter:'ezmoney',label:'00988A 主動統一全球創新',title:'統一全球創新主動式ETF基金',url:'https://www.ezmoney.com.tw/ETF/Transaction/PCF'},
 '00990A':{adapter:'yuanta',url:'https://www.yuantaetfs.com/tradeInfo/pcf/00990A'},
 '00415A':{adapter:'capital',url:'https://www.capitalfund.com.tw/etf/product/detail/504/buyback'},
 '00992A':{adapter:'capital',url:'https://www.capitalfund.com.tw/etf/product/detail/500/buyback'},
 '00982A':{adapter:'capital',url:'https://www.capitalfund.com.tw/etf/product/detail/399/buyback'},
 '00405A':{adapter:'fubon',url:'https://websys.fsit.com.tw/FubonETF/Trade/Assets.aspx?lan=TW&stkId=00405A'}
};
export class SourceBlocked extends Error {}
export async function visibleText(tab){
 const text=await tab.playwright.evaluate(()=>document.body.innerText);
 if(/Web Page Blocked!|Access Denied|verify you are human|checking your browser|unusual traffic|automated queries|驗證您是人類|機器人驗證/i.test(text))throw new SourceBlocked('來源限制自動存取，停止自動嘗試');
 return text;
}
export async function collectLatest(tab,symbol){
 const source=SOURCES[symbol];if(!source)throw Error('Unreviewed fund');
 const p=tab.playwright;
 await visibleText(tab);
 if(source.adapter==='nomura'){
  const panel=p.locator('#Shareholding');await panel.getByText('基金在外流通單位數',{exact:true}).waitFor({state:'visible',timeoutMs:30000});
  const heading=p.locator('h1').filter({hasText:symbol});await heading.waitFor({state:'visible',timeoutMs:20000});
  const table=panel.getByRole('table').first();await table.getByRole('row').nth(1).waitFor({state:'visible',timeoutMs:20000});
  const expand=table.getByText('查看更多',{exact:true});if(await expand.isVisible()){await expand.click();await expand.waitFor({state:'hidden',timeoutMs:20000});}
  const selectedDate=await p.locator('.date-picker2 input[readonly]').evaluate(e=>e.value),title=await heading.innerText();await visibleText(tab);
  return {adapter:'nomura',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),selectedDate,expectedRowCount:(await table.getByRole('row').count())-1,text:title+'\n資料日期：'+selectedDate+'\n'+await panel.innerText()};
 }
 if(source.adapter==='cathay'){
  await p.getByText('基金在外流通單位數',{exact:true}).waitFor({state:'visible',timeoutMs:30000});
  const expand=p.getByText('查看全部',{exact:true});if(await expand.isVisible())await expand.click();
  await p.getByText('全部收合',{exact:true}).waitFor({state:'visible',timeoutMs:20000});
  const text=await visibleText(tab),queryDate=await p.locator('input[name="dp"]').evaluate(e=>e.value);
  return {adapter:'cathay',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),queryDate,expectedRowCount:await p.locator('.bar_table_are').filter({hasText:'證券代碼'}).locator('.bar_table_line').count(),text:text.slice(0,text.indexOf('各類資產佔比')).trim()};
 }
 if(source.adapter==='sinopac'){
  const table=p.getByRole('table').filter({hasText:'證券代碼'}).filter({visible:true});await table.waitFor({state:'visible',timeoutMs:20000});
  return {adapter:'sinopac',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),expectedRowCount:(await table.getByRole('row').count())-1,text:await visibleText(tab)};
 }
 if(source.adapter==='first'){
  const heading=p.getByRole('heading',{name:source.title,exact:true});await heading.waitFor({state:'visible',timeoutMs:20000});
  await p.getByRole('link',{name:'申購買回清單',exact:true}).click();const panel=p.locator('#ETF_data_outer');await panel.getByText('其他資產',{exact:true}).waitFor({state:'visible',timeoutMs:20000});
  const body=await visibleText(tab),queryDate=body.match(/資料日期：(\d{4}-\d{2}-\d{2})/)?.[1];if(!queryDate)throw Error('Missing PCF date');
  return {adapter:'first',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),queryDate,text:(await heading.innerText())+'\n'+await panel.innerText()};
 }
 if(source.adapter==='kgi'){
  await p.getByRole('heading',{name:/凱基台灣主動式 ETF 基金/}).waitFor({state:'visible',timeoutMs:20000});
  const expand=p.getByRole('link',{name:'看更多'});
  for(let i=0;i<30&&await expand.isVisible();i++)await expand.click();
  const text=await visibleText(tab);if(text.includes('看更多'))throw Error('Incomplete holdings');
  return {adapter:'kgi',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text};
 }
 if(source.adapter==='mega'){
  await p.getByText('00996A TT Equity',{exact:true}).waitFor({state:'visible',timeoutMs:20000});
  const expand=p.getByRole('link',{name:'看更多',exact:true});if(await expand.isVisible())await expand.click();
  await p.getByRole('link',{name:'收回',exact:true}).waitFor({state:'visible',timeoutMs:20000});
  return {adapter:'mega',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:await visibleText(tab)};
 }
 if(source.adapter==='taishin'){
  const heading=p.getByRole('heading',{name:/台新台灣優勢成長主動式ETF基金 \(00987A\)/});await heading.waitFor({state:'visible',timeoutMs:20000});
  await p.getByRole('tab',{name:'投資組合',exact:true}).click();const panel=p.getByRole('tabpanel',{name:'投資組合',exact:true});await panel.getByText('股票合計',{exact:true}).waitFor({state:'visible',timeoutMs:20000});
  const queryDate=(await panel.getByRole('textbox').evaluate(e=>e.value)).replaceAll('-','/');await visibleText(tab);
  return {adapter:'taishin',fundSymbol:symbol,sourceUrl:await tab.url(),queryDate,observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:(await heading.innerText())+'\n'+await panel.innerText()};
 }
 if(source.adapter==='ctbc'){
  const main=p.getByRole('main');
  if((await tab.url()).endsWith('/Info')){await main.getByRole('heading',{name:new RegExp('^'+symbol+' 中國信託')}).waitFor({state:'visible',timeoutMs:30000});const picker=main.getByRole('combobox');if(await picker.isVisible())await picker.selectOption({label:'投資組合'});else await main.getByRole('button',{name:'投資組合',exact:true}).click();}
  await main.getByRole('heading',{name:/基金資產 \(資料日期：/}).waitFor({state:'visible',timeoutMs:20000});
  const expand=main.getByText('看更多',{exact:true});
  if(await expand.isVisible()){await expand.click();await main.getByText('顯示更少',{exact:true}).waitFor({state:'visible',timeoutMs:20000});}
  await visibleText(tab);
  return {adapter:'ctbc',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:await main.innerText()};
 }
 if(source.adapter==='ezmoney'){
  await p.getByRole('combobox').selectOption({label:source.label});
  const heading=p.getByRole('columnheader',{name:new RegExp('^'+source.title+' \\d{3}/\\d{2}/\\d{2} 申購買回清單公告$')});
  await heading.waitFor({state:'visible',timeoutMs:20000});
  await visibleText(tab);
  const date=(await heading.innerText()).match(/\d{3}\/\d{2}\/\d{2}/)?.[0];
  if(!date)throw Error('No dated announcement');
  return (await collectEzmoney(tab,{announcementDates:[date],fundSymbol:symbol}))[0];
 }
 if(source.adapter==='yuanta'){
  await p.getByRole('heading',{name:'基金權重-股票',exact:true}).waitFor({state:'visible',timeoutMs:20000});
  const equities=p.locator('.each_table').filter({hasText:'商品代碼'});
  const expand=equities.getByText('展開',{exact:true});
  if(await expand.isVisible())await expand.click();
  await equities.getByText('收合',{exact:true}).waitFor({state:'visible',timeoutMs:20000});
  await visibleText(tab);return collectYuantaVisible(tab);
 }
 if(source.adapter==='fuhhwa'){
  await p.getByRole('heading',{name:'復華台灣未來50主動式ETF基金 (基金之配息來源可能為收益平準金)',exact:true}).waitFor({state:'visible',timeoutMs:20000});
  await p.getByRole('tab',{name:'基金資產',exact:true}).click();
  const main=p.getByRole('main');
  await main.getByRole('columnheader',{name:'證券代號',exact:true}).waitFor({state:'visible',timeoutMs:20000});
  const expand=main.getByText('展開更多',{exact:true});
  if(await expand.isVisible()){await expand.click();await expand.waitFor({state:'hidden',timeoutMs:20000});}
  await visibleText(tab);
  return {adapter:'fuhhwa',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:await main.innerText()};
 }
 if(source.adapter==='allianz'){
  const fundPicker=p.getByRole('combobox').filter({hasText:/主動安聯/});
  await fundPicker.waitFor({state:'visible',timeoutMs:20000});
  await fundPicker.click();
  await p.getByRole('option',{name:source.label??'00993A 主動安聯台灣',exact:true}).click();
  const main=p.getByRole('main').filter({hasText:source.title??'00993A 安聯台灣主動式ETF'});
  await main.waitFor({state:'visible',timeoutMs:20000});
  const equities=main.getByRole('table').filter({hasText:'股票代號'});
  await equities.waitFor({state:'visible',timeoutMs:20000});
  const expand=equities.getByText('顯示更多',{exact:true});
  if(await expand.isVisible()){await expand.click();await expand.waitFor({state:'hidden',timeoutMs:20000});}
  await visibleText(tab);
  return {adapter:'allianz',fundSymbol:symbol,sourceUrl:await tab.url(),observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:await main.innerText()};
 }
 if(source.adapter==='capital'){
  await p.getByRole('button',{name:/展開全部/}).waitFor({state:'visible',timeoutMs:20000});
  await p.getByRole('button',{name:/展開全部/}).click();
  const text=await visibleText(tab),asOf=text.match(/(\d{4}-\d{2}-\d{2})\n每基數申購總價金差額/)?.[1];
  const date=await p.getByRole('textbox',{name:'date picker'}).evaluate(e=>e.value);
  if(!asOf||!/^\d{4}\/\d{2}\/\d{2}$/.test(date))throw Error('Missing Capital date');
  return collectCapitalVisible(tab,{queryDate:date,expectedAsOf:asOf,fundSymbol:symbol});
 }
 const text=await visibleText(tab),asOf=text.match(/資料日期：(\d{4}\/\d{2}\/\d{2})/)?.[1];
 if(!asOf)throw Error('Missing Fubon data date');
 return collectFubonVisible(tab,{expectedAsOf:asOf});
}
