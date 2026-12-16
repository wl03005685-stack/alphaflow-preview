// Run only through the Browser skill's Node REPL with an existing supported Tab.
// No hidden state, endpoint guessing, credentials, or direct HTTP requests.
export async function collectFubonVisible(tab,{expectedAsOf}){
 const sourceUrl=await tab.url(),u=new URL(sourceUrl);
 if(u.origin!=='https://websys.fsit.com.tw'||u.pathname!=='/FubonETF/Trade/Assets.aspx'||u.searchParams.get('stkId')!=='00405A')throw Error('Unexpected issuer page');
 const text=await tab.playwright.evaluate(()=>document.body.innerText);
 if(text.match(/資料日期：(\d{4}\/\d{2}\/\d{2})/)?.[1]!==expectedAsOf)throw Error('Wait for requested data date');
 const begin=text.indexOf('00405A 主動富邦台灣龍耀'),end=text.indexOf('股票合計',begin),lineEnd=text.indexOf('\n',end);
 if(begin<0||end<0||lineEnd<0)throw Error('Incomplete table');
 return {adapter:'fubon',fundSymbol:'00405A',sourceUrl,observedOn:new Date().toISOString().slice(0,10),text:text.slice(begin,lineEnd).trim()};
}
export async function collectCapitalVisible(tab,{queryDate,expectedAsOf,fundSymbol="00982A"}){
 const sourceUrl=await tab.url();
 const id={'00982A':'399','00992A':'500','00415A':'504'}[fundSymbol];
 if(!id||sourceUrl!==`https://www.capitalfund.com.tw/etf/product/detail/${id}/buyback`)throw Error('Unexpected issuer page');
 const text=await tab.playwright.evaluate(()=>document.body.innerText),begin=text.indexOf('申購買回清單公告'),end=text.indexOf('【備註】',begin);
 if(begin<0||end<0||!text.slice(begin,end).includes('收合'))throw Error('Expand all equities first');
 if(text.match(/(\d{4}-\d{2}-\d{2})\n每基數申購總價金差額/)?.[1]!==expectedAsOf)throw Error('Wait for requested baseline');
 return {adapter:'capital',fundSymbol,sourceUrl,queryDate,observedOn:new Date().toISOString().slice(0,10),text:text.slice(begin,end).trim()};
}
export async function collectEzmoney(tab,{announcementDates,onCapture,fundSymbol="00981A"}){
 if(new URL(await tab.url()).pathname!=='/ETF/Transaction/PCF')throw Error('Open the verified issuer PCF page first');
 if(!Array.isArray(announcementDates)||announcementDates.length>20)throw Error('Use a bounded batch of at most 20 dates');
 const titles={'00981A':'統一台股增長主動式ETF基金','00403A':'統一台股升級50主動式ETF基金','00988A':'統一全球創新主動式ETF基金'};
 if(!titles[fundSymbol])throw Error('Unreviewed fund');
 const output=[];
 for(const date of announcementDates){
  if(!/^\d{3}\/\d{2}\/\d{2}$/.test(date))throw Error('Use observed ROC calendar dates');
  const heading=tab.playwright.getByRole('columnheader',{name:titles[fundSymbol]+' '+date+' 申購買回清單公告',exact:true});
  if(!await heading.isVisible()){
  await tab.playwright.getByRole('textbox',{name:'yyy/mm/dd'}).fill(date);
  await tab.playwright.getByRole('button',{name:'查詢',exact:true}).click();
  await tab.playwright.getByRole('columnheader',{name:titles[fundSymbol]+' '+date+' 申購買回清單公告',exact:true}).waitFor({state:'visible',timeoutMs:15000});
  }
  const expand=tab.playwright.getByText('展開全部▼',{exact:true});
  if(await expand.isVisible()){await expand.click();await expand.waitFor({state:'hidden',timeoutMs:15000});}
  const text=await tab.playwright.evaluate(()=>document.body.innerText);
  const begin=text.indexOf('股票代號:'+fundSymbol),end=text.indexOf('友善列印');
  if(begin<0||end<begin||!text.includes('股票代號\t股票名稱\t股數\t持股權重'))throw Error('Unexpected issuer page; inspect before retry');
  const capture={adapter:'ezmoney',fundSymbol,sourceUrl:'https://www.ezmoney.com.tw/ETF/Transaction/PCF',requestedAnnouncement:date,observedOn:new Date().toISOString().slice(0,10),text:text.slice(begin,end).trim()};
  output.push(capture);if(onCapture)await onCapture(capture);
 }
 return output;
}
export async function collectYuantaVisible(tab){
 if(await tab.url()!=='https://www.yuantaetfs.com/tradeInfo/pcf/00990A')throw Error('Open the verified issuer page first');
 const text=await tab.playwright.evaluate(()=>document.body.innerText);
 const requestedAnnouncement=await tab.playwright.getByRole('textbox').evaluate(el=>el.value);
 if(!/^\d{4}\/\d{2}\/\d{2}$/.test(requestedAnnouncement)||text.match(/公告日期：\s*(\d{4}\/\d{2}\/\d{2})/)?.[1]!==requestedAnnouncement)throw Error('Requested announcement differs from displayed announcement; historical page did not update');
 if(!text.includes('基金權重-股票')||!text.includes('收合'))throw Error('Expand the complete equity table first');
 const begin=text.indexOf('上傳時間'),end=text.indexOf('【');
 return {adapter:'yuanta',sourceUrl:await tab.url(),requestedAnnouncement,observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:text.slice(begin,end>begin?end:undefined).trim()};
}
