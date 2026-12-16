import {createHash} from 'node:crypto';
export const sourceUrl='https://zdsetf.com/etf/00406A';
export const hash=x=>createHash('sha256').update(x).digest('hex');
export function parse(html,{now=new Date().toISOString(),official=[]}={}){
 if(/Access Denied|verify you are human|captcha|Just a moment/i.test(html))throw Error('Source blocked; no retry');
 const sourceDisplayedDate=html.match(/<h2>持股變化<\/h2>\s*<span[^>]*>(\d{4}-\d{2}-\d{2})<\/span>/)?.[1];
 const localDate=new Date(Date.parse(now)+8*3600000).toISOString().slice(0,10);
 if(!sourceDisplayedDate||!/^\d{4}-\d{2}-\d{2}$/.test(sourceDisplayedDate)||!Number.isFinite(Date.parse(sourceDisplayedDate+'T00:00:00Z'))||new Date(sourceDisplayedDate).toISOString().slice(0,10)!==sourceDisplayedDate)throw Error('Invalid source holdings date');
 const declared=Number(html.match(/全部持股<\/span>\s*<span[^>]*>(\d+)<\/span>/)?.[1]);
 const pane=html.match(/<div[^>]*class="tab-pane"[^>]*data-tab="all"[^>]*>([\s\S]*?)<\/table>/)?.[1];
 if(!pane||!declared)throw Error('Full holdings missing');
 const holdings=[...pane.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].flatMap(m=>{
  const c=[...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(x=>x[1].replace(/<[^>]+>/g,'').trim());
  return c.length===5&&/^\d{4}$/.test(c[0])?[{symbol:c[0],name:c[1],shares:Number(c[2].replaceAll(',','')),weightPercent:Number(c[3])}]:[];
 });
 if(holdings.length!==declared||new Set(holdings.map(h=>h.symbol)).size!==declared||holdings.some(h=>!Number.isSafeInteger(h.shares)||h.shares<0||!Number.isFinite(h.weightPercent)||h.weightPercent<0||h.weightPercent>100))throw Error('Invalid/incomplete holdings');
 if(holdings.reduce((a,h)=>a+h.weightPercent,0)>101)throw Error('Invalid total weight');
 const matches=official.filter(s=>s.fundSymbol==='00406A'&&s.holdings.length===holdings.length&&s.holdings.every(h=>holdings.some(x=>h.symbol===x.symbol&&h.shares===x.shares&&h.weightPercent===x.weightPercent)));
 const same=matches.find(s=>s.asOf===sourceDisplayedDate&&s.asOf<=localDate);
 const provisionalHoldingsAsOf=new Date(Date.parse(sourceDisplayedDate+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 const offsetMatched=matches.some(s=>s.asOf===provisionalHoldingsAsOf);
 const weekend=[0,6].includes(new Date(provisionalHoldingsAsOf+'T00:00:00Z').getUTCDay());
 const sourceDateAhead=sourceDisplayedDate>localDate;
 // The authorized rule is the displayed day minus one calendar day. A next-day
 // display is retained as an explicit warning; only a truly future provisional
 // holdings day is rejected. The source's original date is never rewritten.
 if(provisionalHoldingsAsOf>localDate){
  const error=new Error(`Future source holdings date ${provisionalHoldingsAsOf} (source displays ${sourceDisplayedDate}) exceeds Taiwan retrieval date ${localDate}; preserve previous valid data`);
  error.code='SOURCE_FUTURE_DATE';
  error.details={sourceDisplayedDate,provisionalHoldingsAsOf,sourceDateAhead,calendarReview:weekend?'weekend_requires_review':'holiday_status_not_verified',holdingCount:holdings.length,totalWeightPercent:holdings.reduce((a,h)=>a+h.weightPercent,0),contentMatchesOfficialDates:matches.map(s=>s.asOf),holdings,netAssetsTwd:null,fundUnits:null};
  throw error;
 }
 return {schemaVersion:2,fundSymbol:'00406A',source:'zdsetf.com',sourceUrl,checkedAt:now,sourceDisplayedDate,provisionalHoldingsAsOf,sourceDateAhead,dateRule:'user_authorized_display_date_minus_one_calendar_day',dateRuleConfirmedBySource:false,calendarReview:weekend?'weekend_requires_review':'holiday_status_not_verified',holdingsAsOf:same?sourceDisplayedDate:null,dateStatus:same?'same_date_official_verified':offsetMatched?'user_offset_content_matched':matches.length?'date_conflict':'user_offset_unverified',contentMatchesOfficialDates:matches.map(s=>s.asOf),fundUnits:null,netAssetsTwd:null,holdings,sha256:hash(html),status:'collected_for_backup',officialHistoryModified:false};
}
export function render(r){
 const esc=s=>String(s??'未知').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const sourceDateNotice=r.sourceDateAhead?'<br>來源標示為隔日；依既有減一天規則暫定使用，日期規則未獲來源確認。':'';
 return `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>00406A 第三方持股檢視</title><style>body{font:16px system-ui;background:#f3f6fa;color:#163047;max-width:1000px;margin:32px auto;padding:16px}section{background:white;padding:24px;border-radius:16px}table{width:100%;border-collapse:collapse}td,th{padding:10px;border-bottom:1px solid #dde4ea;text-align:right}td:first-child,th:first-child{text-align:left}.notice{padding:16px;background:#fff3d4;border-radius:8px}header{position:sticky;top:0;background:#f3f6fa;padding:8px}input{padding:10px;width:240px}</style><header><h1>00406A 第三方持股檢視</h1><p>來源：<a href="${sourceUrl}">zdsetf.com</a>　${r.holdings.length} 檔持股</p></header><section><p class="notice">網站標示日期：<b>${esc(r.sourceDisplayedDate)}</b>${sourceDateNotice}<br>暫定持股日（依使用者指定，標示日期減一天）：<b>${esc(r.provisionalHoldingsAsOf)}</b><br>已確認持股基準日：<b>${esc(r.holdingsAsOf)}</b><br>日期核對：${r.dateStatus==='same_date_official_verified'?'同日官方完整持股相符':r.dateStatus==='user_offset_content_matched'?'減一天後與官方持股內容相符（日期規則待來源證實）':r.dateStatus==='date_conflict'?'官方內容與暫定日期不符，待確認':'暫定日期尚待核對'}<br>內容完全相符的官方日期：${esc(r.contentMatchesOfficialDates.join("、")||"尚無")}<br>核對時間：${esc(new Date(r.checkedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}))}（台灣）</p><p>第三方備援用於主頁持股與原始股數變化，日期依暫定規則標示；不混入官方歷史、成本或回測。基金資產與單位數未知；持股市值不當作基金規模。</p><input id="search" placeholder="輸入股票代號或名稱" aria-label="搜尋股票"><table><thead><tr><th>股票</th><th>股數</th><th>張數</th><th>權重</th></tr></thead><tbody>${r.holdings.sort((a,b)=>a.symbol.localeCompare(b.symbol)).map(h=>`<tr><td>${esc(h.symbol)} ${esc(h.name)}</td><td>${h.shares.toLocaleString('zh-TW')}</td><td>${(h.shares/1000).toLocaleString('zh-TW')}</td><td>${h.weightPercent}%</td></tr>`).join('')}</tbody></table></section><script>document.getElementById('search').addEventListener('input',e=>{for(const row of document.querySelectorAll('tbody tr'))row.hidden=!row.textContent.includes(e.target.value.trim())})</script></html>`;
}


