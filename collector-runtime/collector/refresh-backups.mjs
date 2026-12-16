// Small deterministic daytime backup pass; always run under run-backups.sh's host lock.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';
import {syncPublishedData, publishDailyData} from './publisher.mjs';
import {collectGlobalBackups} from './third-party-global.mjs';
import {loadThirdPartyHoldings} from './third-party-data.mjs';
import {validateThirdPartyHoldings} from '../web/third-party-data.js';
import {dispatchPreview, recordPreviewRequest} from './preview-sync.mjs';

const HOST_PROTECTED = ['state/last-run.json', 'state/task-status.json'];
const PUBLIC_PROTECTED = ['web/collection-checks.json', 'web/collection-status.json'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;

// Include retrieval time and raw evidence hash: a new verified source observation
// must reach friends even if the issuer's holdings date and quantities are unchanged.
export function canonicalBackupFeed(input, {now = Date.now()} = {}) {
  const valid = validateThirdPartyHoldings(input, {now});
  for (const group of Object.values(valid)) {
    group.series.sort((a, b) => a.asOf.localeCompare(b.asOf) || a.retrievedAt.localeCompare(b.retrievedAt));
    for (const row of group.series) row.holdings.sort((a, b) => a.symbol.localeCompare(b.symbol));
  }
  return JSON.stringify(ordered(valid));
}

function snapshotProtected(root, names) {
  return Object.fromEntries(names.map(name => {
    const file = path.join(root, name);
    return [name, fs.existsSync(file) ? digest(fs.readFileSync(file)) : null];
  }));
}

function assertProtected(root, baseline) {
  for (const [name, expected] of Object.entries(baseline)) {
    const file = path.join(root, name), current = fs.existsSync(file) ? digest(fs.readFileSync(file)) : null;
    if (current !== expected) throw Error(`Protected scheduled evidence changed: ${name}`);
  }
}

function saveReceipt(root, report) {
  const dir = path.join(root, 'state', 'backup-refresh');
  fs.mkdirSync(dir, {recursive: true});
  const bytes = `${JSON.stringify(report, null, 2)}\n`;
  fs.writeFileSync(path.join(dir, `${report.runId}.json`), bytes, {flag: 'wx'});
  const temporary = path.join(dir, `latest.${process.pid}.${randomUUID()}.tmp`);
  fs.writeFileSync(temporary, bytes, {flag: 'wx'});
  fs.renameSync(temporary, path.join(dir, 'latest.json'));
}

export async function refreshBackups(root, {
  now = () => new Date(), sync = syncPublishedData, collect = collectGlobalBackups,
  publish = publishDailyData, dispatch = dispatchPreview, recordPreview = recordPreviewRequest,
} = {}) {
  root = path.resolve(root);
  const clock = () => new Date(typeof now === 'function' ? now() : now).toISOString();
  const startedAt = clock();
  const report = {schemaVersion: 1, runId: `backup-refresh-${startedAt.replace(/\D/g, '')}-${randomUUID().slice(0, 8)}`,
    execution: 'deterministic_program', startedAt, funds: {}, status: 'started',
    publication: {status: 'not_attempted'}, previewSync: {status: 'not_attempted'}};
  const intakeExit = process.env.ALPHAFLOW_BACKUP_00406A_EXIT;
  if (/^\d{1,3}$/.test(intakeExit ?? '')) {
    report.thirdParty00406AIntake = {exitCode: Number(intakeExit), guard: 'existing_six_hour_minimum', attemptedBy: 'run-backups.sh'};
    if (Number(intakeExit) !== 0) report.sourceFailures = true;
  }
  const hostBefore = snapshotProtected(root, HOST_PROTECTED);
  let publicBefore = null;
  try {
    const base = await sync(root);
    assertProtected(root, hostBefore);
    // The formal revision is authoritative. Never compare fresh synchronized
    // public state to a stale local copy from before synchronization.
    publicBefore = snapshotProtected(root, PUBLIC_PROTECTED);
    report.base = {runId: base.runId ?? null, contentId: base.contentId, syncStats: base.syncStats ?? null};
    const tracking = readJson(path.join(root, 'web', 'tracking-data.json'));
    const validationNow = Date.parse(clock());
    const before = canonicalBackupFeed(tracking.thirdPartyHoldings, {now: validationNow});
    report.globalIntake = await collect(root, {now});
    // This production loader reparses saved complete raw HTML and verifies its
    // hash and every row; collection receipts alone are never import authority.
    const loaded = loadThirdPartyHoldings(root, tracking.thirdPartyHoldings, {now: Date.parse(clock())});
    report.rejected = loaded.rejected;
    const after = canonicalBackupFeed(loaded.holdings, {now: Date.parse(clock())});
    report.feed = {changed: before !== after, beforeSha256: digest(before), afterSha256: digest(after)};
    report.acquisitionFinishedAt = clock();
    assertProtected(root, hostBefore);
    assertProtected(root, publicBefore);
    if (!report.feed.changed) {
      report.status = 'no_new_valid_data';
      report.publication = {status: 'skipped', reason: 'canonical_feed_unchanged'};
      report.previewSync = {status: 'skipped', reason: 'canonical_feed_unchanged'};
    } else {
      const proof = await publish(root, report, base, {historyOnly: true});
      if (proof?.verified !== true || proof.runId !== report.runId || !/^[a-f0-9]{64}$/.test(proof.contentId ?? '')) {
        throw Error('Backup publication was not verified for this run');
      }
      report.publication = {status: 'verified', ...proof};
      assertProtected(root, hostBefore);
      assertProtected(root, publicBefore);
      report.previewSync = await dispatch(report);
      report.previewRequestArchive = await recordPreview(root, report);
      report.status = report.previewSync?.status === 'requested' ? 'published' : 'preview_failed';
    }
    if (report.globalIntake?.results?.some(row => row.status === 'failed')) report.sourceFailures = true;
  } catch (error) {
    report.status = 'failed';
    report.error = String(error.message).slice(0, 600);
  } finally {
    try {
      assertProtected(root, hostBefore);
      if (publicBefore) assertProtected(root, publicBefore);
      report.protectedScheduledStateUnchanged = true;
    } catch (error) {
      report.protectedScheduledStateUnchanged = false;
      report.status = 'failed';
      report.error = String(error.message).slice(0, 600);
    }
    report.finishedAt = clock();
    saveReceipt(root, report);
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv.indexOf('--root');
  const result = await refreshBackups(arg >= 0 ? process.argv[arg + 1] : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'failed' ? 2 : result.status === 'preview_failed' ? 6 : result.sourceFailures ? 5 : 0;
}
