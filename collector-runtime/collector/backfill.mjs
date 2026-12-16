import {chromium} from 'playwright';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runCtbcBackfill,runCapitalInnovationBackfill,runCapitalBackfill,runFuhhwaBackfill,runAllianzBackfill} from './backfill-core.mjs';
import {syncPublishedData,publishDailyData} from './publisher.mjs';
import {collectCapitalVisible} from '../scripts/browser-collectors.mjs';
import {collectLatest,visibleText,SOURCES,SourceBlocked} from '../scripts/latest-collectors.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
const fund=args.includes('--allianz-high-dividend')?'00984A':args.includes('--ctbc')?'00406A':args.includes('--capital-innovation')?'00992A':args.includes('--fuhhwa')?'00991A':args.includes('--allianz')?'00993A':'00982A';
if(args.length>1||args.some(x=>!['--allianz-high-dividend','--ctbc','--fuhhwa','--allianz','--capital-innovation'].includes(x)))throw Error('Unrecognized backfill option');
const base=await syncPublishedData(root);
const browser=await chromium.launch({headless:true});
try{
 const report=await (fund==='00406A'?runCtbcBackfill:fund==='00992A'?runCapitalInnovationBackfill:fund==='00991A'?runFuhhwaBackfill:['00993A','00984A'].includes(fund)?runAllianzBackfill:runCapitalBackfill)({root,fundSymbol:fund,publish:r=>publishDailyData(root,r,base,{historyOnly:true}),collect:async({queryDate,asOf})=>{
  console.log('BACKFILL '+fund+' holdings='+asOf+' query='+queryDate);
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const page=await context.newPage();page.setDefaultTimeout(20000);
  const tab={url:async()=>page.url(),playwright:page};
  try{
   if(fund==='00406A'){
    await page.goto(SOURCES[fund].url,{waitUntil:'domcontentloaded',timeout:45000});await visibleText(tab);await collectLatest(tab,fund);
    const main=page.getByRole('main');await main.getByRole('heading',{name:/基金資產 \(資料日期：/}).waitFor({state:'visible',timeout:20000});
    await main.getByRole('textbox').click();
    if(asOf.startsWith('2026-09')&&await main.getByRole('button',{name:'10月 2026',exact:true}).isVisible()){await main.locator('button.vc-prev').click();await main.getByRole('button',{name:'9月 2026',exact:true}).waitFor({state:'visible'});}
    const d=new Date(asOf+'T00:00:00Z'),label=d.getUTCFullYear()+'年'+(d.getUTCMonth()+1)+'月'+d.getUTCDate()+'日星期'+'日一二三四五六'[d.getUTCDay()];
    await main.getByRole('button',{name:label,exact:true}).filter({visible:true}).click();
    await main.getByRole('heading',{name:'基金資產 (資料日期：'+queryDate+')',exact:true}).waitFor({state:'visible',timeout:20000});
    return {...await collectLatest(tab,fund),queryDate};
   }
   if(['00993A','00984A'].includes(fund)){
    await page.goto(SOURCES[fund].url,{waitUntil:'domcontentloaded',timeout:45000});await visibleText(tab);
    await page.getByRole('combobox').filter({hasText:/主動安聯/}).click();
    await page.getByRole('option',{name:SOURCES[fund].label??'00993A 主動安聯台灣',exact:true}).click();
    const main=page.getByRole('main').filter({hasText:SOURCES[fund].title??'00993A 安聯台灣主動式ETF'});
    await main.waitFor({state:'visible'});await main.getByRole('combobox').click();
    const calendar=page.getByRole('dialog',{name:'Choose Date',exact:true});await calendar.waitFor({state:'visible'});
    // Bounded, reviewed September 2026 batch. Never select an ambiguous adjacent-month day.
    let matched=false;
    for(let i=0;i<12;i++){
     const year=await calendar.getByRole('button',{name:'Choose Year',exact:true}).innerText(),month=await calendar.getByRole('button',{name:'Choose Month',exact:true}).innerText();
     if(year.trim()==='2026'&&month.trim()==='九月'){matched=true;break;}
     await calendar.getByRole('button',{name:'Previous Month',exact:true}).click();
    }
    if(!matched)throw Error('Requested calendar month unavailable');
    await calendar.locator('[data-date="2026-9-'+Number(queryDate.slice(-2))+'"]').click();
    await main.getByText('('+asOf.replaceAll('-','/')+')每受益權單位淨資產價值(元)*',{exact:true}).waitFor({state:'visible',timeout:20000});
    const expand=main.getByRole('table').filter({hasText:'股票代號'}).getByText('顯示更多',{exact:true});
    if(await expand.isVisible()){await expand.click();await expand.waitFor({state:'hidden'});}
    await visibleText(tab);
    return {adapter:'allianz',fundSymbol:fund,sourceUrl:await tab.url(),queryDate,observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:await main.innerText()};
   }
   if(fund==='00991A'){
    await page.goto(SOURCES[fund].url,{waitUntil:'domcontentloaded',timeout:45000});
    await visibleText(tab);
    await page.getByRole('tab',{name:'基金資產',exact:true}).click();
    const main=page.getByRole('main'),input=main.getByRole('textbox',{name:'請選擇日期',exact:true});
    await input.click();
    await page.getByRole('spinbutton',{name:'Year',exact:true}).filter({visible:true}).fill('2026');
    await page.getByRole('combobox').filter({has:page.getByRole('option',{name:'九月',exact:true}),visible:true}).selectOption({label:'九月'});
    await page.getByLabel('九月 '+Number(queryDate.slice(-2))+', 2026',{exact:true}).filter({visible:true}).click();
    await main.getByRole('button',{name:'查詢',exact:true}).click();
    await main.getByText('(日期：'+queryDate+')',{exact:true}).waitFor({state:'visible',timeout:20000});
    const expand=main.getByText('展開更多',{exact:true});if(await expand.isVisible()){await expand.click();await expand.waitFor({state:'hidden'});}
    await visibleText(tab);
    return {adapter:'fuhhwa',fundSymbol:fund,sourceUrl:await tab.url(),queryDate,observedOn:new Date(Date.now()+8*3600000).toISOString().slice(0,10),text:await main.innerText()};
   }
   await page.goto(SOURCES[fund].url,{waitUntil:'load',timeout:60000});
   await visibleText(tab);
   await page.getByRole('button',{name:/展開全部/}).waitFor({state:'visible'});
   const input=page.getByRole('textbox',{name:'date picker',exact:true});
   await input.fill(queryDate);await input.press('Enter');
   let matched=false;
   for(let attempt=0;attempt<30;attempt++){
    const text=await visibleText(tab);
    if(text.match(/(\d{4}-\d{2}-\d{2})\n每基數申購總價金差額/)?.[1]===asOf&&(await input.inputValue())===queryDate){matched=true;break;}
    await new Promise(r=>setTimeout(r,1000));
   }
   if(!matched)throw Error('Official page did not return requested baseline '+asOf);
   const expand=page.getByRole('button',{name:/展開全部/});if(await expand.isVisible())await expand.click();
   await visibleText(tab);
   return await collectCapitalVisible(tab,{queryDate,expectedAsOf:asOf,fundSymbol:fund});
  }catch(error){
   try{await visibleText(tab);}catch(block){if(block instanceof SourceBlocked)throw block;}
   throw error;
  }finally{await context.close();}
 }});
 console.log(JSON.stringify(report,null,2));console.log('ALPHAFLOW_BACKFILL_EXIT='+report.exitCode);process.exitCode=report.exitCode;
}finally{await browser.close();}
