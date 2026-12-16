import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateCollected} from '../server/collected-validation.mjs';

export const GLOBAL_BACKUP_SYMBOLS = Object.freeze(['00988A', '00990A']);
const SOURCE_ID = 'zdsetf.public.holdings';
const SUCCESS_INTERVAL = 2 * 60 * 60 * 1000;
const FAILURE_INTERVAL = 60 * 60 * 1000;
const sourceUrl = symbol => `https://zdsetf.com/etf/${symbol}`;
const hash = html => createHash('sha256').update(html, 'utf8').digest('hex');

// Reviewed 2026-11-27 and 2026-12-02 against saved public full-holdings responses and
// their explicit-market independent cross-checks. ZDS strips markets on 990A.
// This is an identity dictionary, not an official-date/data availability gate.
// Unknown bare codes, or changed names, require review instead of guessing.
const REVIEWED_BARE_IDENTITIES = Object.freeze({
  '00988A': [
    ['3017', '3017', '奇鋐科技'], ['3443', '3443', '創意'], ['1303', '1303', '南亞'],
    ['2330', '2330', '台積電'], ['3037', '3037', '欣興'], ['2454', '2454', '聯發科技'],
    ['3711', '3711', '日月光投資控股'], ['6223', '6223', '旺矽科技'], ['3665', '3665', '貿聯-KY'],
    ['2383', '2383', '台光電'],
  ],
  '00990A': [
    ['MSFT', 'MSFT US', 'Microsoft Corp'], ['GOOGL', 'GOOGL US', 'Alphabet 公司'],
    ['META', 'META US', 'META PLATFORMS INC COM USD.000006'], ['AMZN', 'AMZN US', 'AMAZON. COM INC'],
    ['2330', '2330', '台積電'], ['AAPL', 'AAPL US', '蘋果公司'], ['LLY', 'LLY US', '禮來公司'],
    ['CRWD', 'CRWD US', 'Crowdstrike控股公司'], ['GE', 'GE US', 'GENERAL ELECTRIC'],
    ['PANW', 'PANW US', 'PALO ALTO NETWORKS INC COM USD0.0001'],
    ['APP', 'APP US', 'APPLOVIN CORP-CLASS A COM USD.000030000'], ['SNOW', 'SNOW US', 'Snowflake公司'],
    ['NET', 'NET US', 'Cloudflare公司'], ['PLTR', 'PLTR US', '帕蘭提爾科技公司'],
    ['2454', '2454', '聯發科技'], ['SHOP', 'SHOP US', 'SHOPIFY INC - CLASS A'],
    ['AVGO', 'AVGO US', '博通公司'], ['FROG', 'FROG US', 'JFROG LTD'],
    ['U', 'U US', 'UNITY SOFTWARE INC COM NPV'], ['BE', 'BE US', '布魯姆能源公司'],
    ['3017', '3017', '奇鋐科技'], ['HWM', 'HWM US', 'Howmet航太公司'],
    ['TTWO', 'TTWO US', 'TAKE-TWO INTERACTIVE SOFTWARE COM USD0.01'],
    ['AMD', 'AMD US', '超微半導體公司'], ['ANET', 'ANET US', 'Arista網路公司'],
    ['6098', '6098 JP', 'RECRUIT HOLDINGS CO LTD'], ['6857', '6857 JP', 'ADVANTEST CORP'],
    ['MU', 'MU US', '美光科技公司'], ['3443', '3443', '創意'], ['2383', '2383', '台光電'],
    ['COHR', 'COHR US', '連貫公司'], ['SMTC', 'SMTC US', 'SEMTECH CORP'],
    ['4004', '4004 JP', 'RESONAC HOLDINGS CORP'], ['7974', '7974 JP', 'NINTENDO CO LTD'],
    // Additional holdings/aliases checked against saved issuer market-qualified
    // holdings (11/30), the 988A explicit US identity, and issuer/exchange listings.
    ['META', 'META US', 'Meta平台公司'], ['ALAB', 'ALAB US', 'ASTERA LABS INC'],
    ['DELL', 'DELL US', '戴爾科技公司'], ['6787', '6787 JP', 'MEIKO ELECTRONICS CO LTD'],
    ['ANT', 'ANT US', 'ANTHROPIC PBC COM USD .00001'], ['3711', '3711', '日月光投資控股'],
    ['2345', '2345', '智邦科技'], ['STX', 'STX US', 'SEAGATE TECHNOLOGY HOLDINGS'],
    // Verified against the issuer's market-qualified complete 2026-12-04 file.
    ['4062', '4062 JP', 'IBIDEN CO LTD'], ['285A', '285A JP', 'KIOXIA HOLDINGS CORP'],
    ['8996', '8996', '高力熱處理工業'], ['OKTA', 'OKTA US', 'OKTA INC COM NPV'],
    ['MRVL', 'MRVL US', 'MARVELL TECHNOLOGY INC'],
  ],
});

function fail(message, code = 'INVALID_SOURCE') {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function clean(value) {
  return value.replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, entity) => {
    if (entity[0] === '#') {
      const point = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return Number.isInteger(point) && point <= 0x10ffff ? String.fromCodePoint(point) : '\uFFFD';
    }
    return {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '}[entity.toLowerCase()];
  }).replace(/\s+/g, ' ').trim();
}

function isoTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) fail('Invalid retrieval timestamp');
  return date.toISOString();
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

const identityName=value=>clean(value).toUpperCase().replace(/\s*-\s*/g,'-');
export function loadGlobalIdentityHints(root,fundSymbol){
 if(!GLOBAL_BACKUP_SYMBOLS.includes(fundSymbol))return [];
 const web=path.join(root,'web');if(!fs.existsSync(web))return [];
 const hints=new Map();
 for(const file of fs.readdirSync(web).filter(f=>new RegExp('^collected-'+fundSymbol+'-\\d{4}-\\d{2}-\\d{2}\\.json$').test(f))){
  try{
   const source=JSON.parse(fs.readFileSync(path.join(web,file),'utf8')),snapshot=validateCollected(source);
   if(snapshot.fundSymbol!==fundSymbol)continue;
   for(const h of source.holdings){
    if(typeof h.name!=='string'||!h.name.trim())continue;
    if(!/^(?:[A-Z0-9][A-Z0-9.:-]{0,24} (?:US|JP|KS|KP|TW|TWO|HK|CH|LN|GR|FP|NA|AU|CN|SP|SW|CA)|\d{4,6})$/.test(h.symbol))continue;
    const code=h.symbol.split(' ')[0],hint={code,symbol:h.symbol,name:h.name};hints.set(code+'|'+identityName(h.name)+'|'+h.symbol,hint);
   }
  }catch{/* An unvalidated local file is never identity evidence. */}
 }
 return [...hints.values()];
}
export function crosscheckGlobalBackup(root,fundSymbol,group){
 const row=group.series[0],file=path.join(root,'web',`collected-${fundSymbol}-${row.asOf}.json`);
 if(!fs.existsSync(file))return;
 const official=validateCollected(JSON.parse(fs.readFileSync(file,'utf8')));
 if(official.fundSymbol!==fundSymbol||official.asOf!==row.asOf||official.rowCount!==row.rowCount||official.holdings.some(h=>{const b=row.holdings.find(r=>r.symbol===h.symbol);return !b||b.shares!==h.shares||b.weightPercent!==h.weightPercent;}))fail('Backup differs from same-date complete official holdings','OFFICIAL_CONTENT_CONFLICT');
}
function resolveSymbol(raw, name, row, fundSymbol, identityHints=[]) {
  const normalized = raw.toUpperCase().replace(/\s+/g, ' ').trim();
  const explicit = normalized.match(/^([A-Z0-9][A-Z0-9.:-]{0,24}) (US|JP|KS|KP|TW|TWO|HK|CH|LN|GR|FP|NA|AU|CN|SP|SW|CA)$/);
  if (explicit) return ['TW', 'TWO'].includes(explicit[2]) ? explicit[1] : normalized;
  if (!/^[A-Z0-9][A-Z0-9.:-]{0,24}$/.test(normalized)) fail(`Invalid stock symbol: ${raw}`);
  // Explicit HTML market attributes take precedence over the frozen dictionary.
  const marketAttributes = [...row.matchAll(/\bdata-(?:market|country)\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]);
  const flagLabels = [...row.matchAll(/<img\b[^>]*\balt\s*=\s*["']([^"']+)["'][^>]*>/gi)].map(m => m[1]);
  const markets = new Set([...marketAttributes, ...flagLabels].map(x => ({
    US: 'US', USA: 'US', 'UNITED STATES': 'US', '美國': 'US',
    JP: 'JP', JAPAN: 'JP', '日本': 'JP', KS: 'KS', KR: 'KS', KOREA: 'KS', '韓國': 'KS',
    KP: 'KP', TW: 'TW', TAIWAN: 'TW', '台灣': 'TW', '臺灣': 'TW', TWO: 'TW',
  })[clean(x).toUpperCase()]).filter(Boolean));
  if (markets.size > 1) fail(`Conflicting markets for ${raw}`);
  if (markets.size === 1) {
    const market = [...markets][0];
    return market === 'TW' ? normalized : `${normalized} ${market}`;
  }
  const identity = REVIEWED_BARE_IDENTITIES[fundSymbol].find(([code, , reviewedName]) => code === normalized && clean(reviewedName).toUpperCase() === name.toUpperCase());
  if(identity)return identity[1];
  // Only an exact code/company match in a validated, market-qualified issuer
  // snapshot may resolve a new bare identity. This does not verify source dates.
  const candidates=new Set(identityHints.filter(h=>h.code===normalized&&h.symbol.split(' ')[0]===normalized&&identityName(h.name)===identityName(name)).map(h=>h.symbol));
  if(candidates.size===1)return [...candidates][0];
  fail(`Unresolved market for ${raw} (${name}); identity review required`, 'UNKNOWN_MARKET');
}

/** Parse one ordinary public HTML response; no network, official-data, or AI dependency. */
export function parseGlobalBackup(html, {symbol, retrievedAt, identityHints=[]}) {
  if (!GLOBAL_BACKUP_SYMBOLS.includes(symbol)) fail('Unsupported global backup fund');
  if (typeof html !== 'string' || !html.trim()) fail('Empty source response');
  const timestamp = isoTimestamp(retrievedAt);
  if (/captcha|cf-chl-|challenge-platform|verify (?:that )?you are human|access denied|403 forbidden|人機驗證|存取遭拒/i.test(html)) {
    fail('Source access restricted; no retry or bypass', 'ACCESS_RESTRICTED');
  }
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (!heading || !new RegExp(`\\b${symbol}\\b`).test(clean(heading[1]))) fail('Source fund identity does not match');
  const dates = [...html.matchAll(/<h2\b[^>]*>\s*持股變化\s*<\/h2>\s*<span\b[^>]*>(\d{4}-\d{2}-\d{2})<\/span>/gi)];
  if (dates.length !== 1 || !validDate(dates[0][1])) fail('Missing or ambiguous explicit holdings date');
  const asOf = dates[0][1];
  const taiwanToday = new Date(Date.parse(timestamp) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (asOf > taiwanToday) fail('Source holdings date is in the future', 'FUTURE_DATE');
  const dateInputs = [...html.matchAll(/<input\b[^>]*\btype\s*=\s*["']date["'][^>]*>/gi)];
  for (const [input] of dateInputs) {
    const selected = input.match(/\bvalue\s*=\s*["'](\d{4}-\d{2}-\d{2})["']/i)?.[1];
    if (selected && selected !== asOf) fail('Holdings header and selected calendar date disagree', 'DATE_CONFLICT');
  }
  const declaredCounts = [...html.matchAll(/全部持股\s*<\/span>\s*<span\b[^>]*>(\d+)<\/span>/gi)];
  if (declaredCounts.length !== 1) fail('Missing or ambiguous declared full-holdings count');
  const declaredCount = Number(declaredCounts[0][1]);
  if (!Number.isSafeInteger(declaredCount) || declaredCount <= 0 || declaredCount > 1000) fail('Invalid declared row count');
  const panes = [...html.matchAll(/<div\b(?=[^>]*\bclass=["'][^"']*\btab-pane\b[^"']*["'])(?=[^>]*\bdata-tab=["']all["'])[^>]*>([\s\S]*?)<\/table>/gi)];
  if (panes.length !== 1) fail('Missing or ambiguous full-holdings table');
  const pane = panes[0][1];
  const headers = [...pane.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map(m => clean(m[1]));
  if (headers.length !== 5 || headers[0] !== '代號' || headers[1] !== '名稱' || headers[2] !== '股數' || !/^權重/.test(headers[3])) fail('Full-holdings columns changed');
  const holdings = [];
  for (const [row, body] of pane.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...body.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => clean(m[1]));
    if (!cells.length) continue;
    if (cells.length !== 5) fail('Incomplete stock row');
    const [rawSymbol, name, rawShares, rawWeight] = cells;
    if (!name || /期貨|選擇權|\bfutures?\b|\boptions?\b|^現金$|^CASH$/i.test(`${rawSymbol} ${name}`)) fail('Non-equity row in full-equity table');
    if (!/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(rawShares)) fail(`Invalid exact integer shares for ${rawSymbol}`);
    const shares = Number(rawShares.replaceAll(',', ''));
    if (!Number.isSafeInteger(shares) || shares < 0) fail(`Unsafe share amount for ${rawSymbol}`);
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(rawWeight)) fail(`Invalid weight for ${rawSymbol}`);
    const weightPercent = Number(rawWeight.replace('%', ''));
    if (!Number.isFinite(weightPercent) || weightPercent < 0 || weightPercent > 100) fail(`Weight out of range for ${rawSymbol}`);
    holdings.push({symbol: resolveSymbol(rawSymbol, name, row, symbol, identityHints), name, shares, weightPercent});
  }
  if (holdings.length !== declaredCount) fail(`Incomplete holdings: declared ${declaredCount}, parsed ${holdings.length}`, 'INCOMPLETE_HOLDINGS');
  if (new Set(holdings.map(h => h.symbol)).size !== holdings.length) fail('Duplicate stock identity');
  if (holdings.reduce((sum, h) => sum + h.weightPercent, 0) > 101 + 1e-9) fail('Total equity weight exceeds 101%');
  const weekend = [0, 6].includes(new Date(`${asOf}T00:00:00Z`).getUTCDay());
  return {
    schemaVersion: 1, fundSymbol: symbol, sourceId: SOURCE_ID, source: 'zdsetf.com',
    sourceUrl: sourceUrl(symbol), coverage: 'full_equity', sharesBasis: 'actual_shares',
    series: [{asOf, provisionalAsOf: null, sourceDisplayedDate: asOf, retrievedAt: timestamp,
      dateRule: 'source_explicit_holdings_date_no_offset', dateConfidence: 'source_labeled_holdings_date',
      dateRuleConfirmedBySource: true, dateStatus: 'source_labeled',
      calendarReview: weekend ? 'weekend_requires_review' : 'holiday_status_not_verified',
      rowCount: holdings.length, holdings, fundUnits: null, netAssetsTwd: null,
      sha256: hash(html), contentMatchesOfficialDates: []}],
  };
}

function readJson(filename) {
  if (!fs.existsSync(filename)) return null;
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function saveJson(filename, value) {
  const temporary = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {flag: 'wx'});
  fs.renameSync(temporary, filename);
}

/**
 * Collect both funds once each, using separate locks/attempt state.
 * `now` accepts a Date, ISO timestamp, milliseconds, or clock function.
 * Injected fetchers have the standard fetch(url, options) response interface.
 * Failed requests/parses preserve latest.json and wait at least one hour;
 * successful captures wait at least two hours. There is never an HTTP retry.
 */
export async function collectGlobalBackups(root, {now = () => new Date(), fetcher = globalThis.fetch} = {}) {
  const checkedAt = isoTimestamp(typeof now === 'function' ? now() : now);
  const checkedMs = Date.parse(checkedAt);
  const results = [];
  for (const symbol of GLOBAL_BACKUP_SYMBOLS) {
    const dir = path.join(path.resolve(root), 'state', 'third-party-global', symbol);
    fs.mkdirSync(dir, {recursive: true});
    const lock = path.join(dir, '.lock');
    try { fs.mkdirSync(lock); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      results.push({fundSymbol: symbol, status: 'skipped', reason: 'locked'});
      continue;
    }
    const attemptFile = path.join(dir, 'last-attempt.json');
    const id = checkedAt.replace(/[:.]/g, '-');
    let evidence = {};
    try {
      const previousAttempt = readJson(attemptFile);
      const wait = previousAttempt?.status === 'success' ? SUCCESS_INTERVAL : FAILURE_INTERVAL;
      const previousMs = Date.parse(previousAttempt?.checkedAt);
      if (Number.isFinite(previousMs) && checkedMs - previousMs < wait) {
        results.push({fundSymbol: symbol, status: 'skipped', reason: checkedMs < previousMs ? 'clock_regression' : 'cooldown', nextEligibleAt: new Date(previousMs + wait).toISOString()});
        continue;
      }
      saveJson(attemptFile, {checkedAt, status: 'started', sourceUrl: sourceUrl(symbol)});
      const response = await fetcher(sourceUrl(symbol), {signal: AbortSignal.timeout(25000), redirect: 'error', headers: {'Accept': 'text/html', 'User-Agent': 'AlphaFlow-public-holdings/1.0'}});
      const html = await response.text();
      const rawFile = `${id}.html`;
      fs.writeFileSync(path.join(dir, rawFile), html, {flag: 'wx'});
      evidence = {rawFile, sha256: hash(html), httpStatus: response.status, retrievedAt: checkedAt};
      if (!response.ok) fail(`HTTP ${response.status}; no retry`, response.status === 403 ? 'ACCESS_RESTRICTED' : 'HTTP_ERROR');
      const group = parseGlobalBackup(html, {symbol, retrievedAt: checkedAt,identityHints:loadGlobalIdentityHints(root,symbol)});
      crosscheckGlobalBackup(root,symbol,group);
      const latestPath = path.join(dir, 'latest.json');
      const previous = readJson(latestPath);
      if (previous?.series?.at(-1)?.asOf > group.series[0].asOf) fail('Source date regressed; previous valid data preserved', 'DATE_REGRESSION');
      saveJson(path.join(dir, `${id}.json`), group);
      saveJson(latestPath, group);
      const result = {fundSymbol: symbol, checkedAt, status: 'success', ...evidence,
        asOf: group.series[0].asOf, rowCount: group.series[0].rowCount, resultFile: `${id}.json`,
        acquisitionMode: 'ordinary_public_http', nextEligibleAt: new Date(checkedMs + SUCCESS_INTERVAL).toISOString()};
      saveJson(path.join(dir, `${id}.report.json`), result);
      saveJson(attemptFile, result);
      results.push(result);
    } catch (error) {
      const failure = {fundSymbol: symbol, checkedAt, status: 'failed', error: String(error.message), errorCode: error.code ?? null,
        ...evidence, previousValidDataPreserved: true, nextEligibleAt: new Date(checkedMs + FAILURE_INTERVAL).toISOString()};
      saveJson(path.join(dir, `${id}.report.json`), failure);
      saveJson(attemptFile, failure);
      results.push(failure);
    } finally {
      fs.rmdirSync(lock);
    }
  }
  return {schemaVersion: 1, checkedAt, results};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await collectGlobalBackups(process.argv[2] || '.');
  console.log(JSON.stringify(result));
  if (result.results.some(r => r.status === 'failed')) process.exitCode = 1;
}
