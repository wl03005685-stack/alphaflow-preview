## 2026-09-26 — current host update

The collector now supports nine funds, including 00993A Allianz and 00991A Fuhhwa. The user's September 25 update published 00993A successfully. The new Fuhhwa adapter is verified against its full 50-stock fund-assets table; host update and signed publication are still required for 00991A. Use `/update-sources.ps1`, which installs the hash-checked patch and runs collection while preserving the working scheduled launcher. Do not rerun the older repair script.

The 2026 TWSE scheduled calendar handles holidays. Manual and scheduled runs now have separate timestamps; an old mixed-mode timestamp is not proof of a scheduled execution. The next scheduled run establishes the new scheduled-mode field. Prior release notes below describe their status at that time.

## 2026-09-24 — successful task launcher and research follow-up

User reported ALPHAFLOW_RUN_EXIT=0 and ALPHAFLOW_LAUNCH_EXIT=0 after switching the Windows task Action to a PowerShell wrapper saved under LOCALAPPDATA/AlphaFlowObservationCollector/scheduled-launcher.ps1. It runs Ubuntu-24.04 as michael, records scheduled-last.log and propagates the exit code. Task principal remains Interactive. Manually triggered task passed; a subsequent timed 21:30 run is still unverified. Preserve this launcher; do not rerun the older repair-collector.ps1, which expects a direct wsl.exe action.

This release changes research UI and calculations only. Added per-fund data-health tab and JSON export with observed date gaps, missing constituent prices, event exclusions and horizon completeness. Corrected event entry/horizon calculation to use explicit benchmark sessions: missing entry prices never slide to a later date; missing intermediate closes leave horizon results unavailable. Added rolling 20-session training / 5-session test validation selecting only 1/5/10-day holding duration from training results, with closed-trade minimum and explicit independent test accounts. History and training samples may be insufficient; no invented pass rate or claimed alpha.

Official next-source research: 00991A option observed at https://www.fhtrust.com.tw/ETF/trade_list (default page showed another fund's creation/redemption table, not verified 00991A full holdings); 00993A entry https://etf.allianzgi.com.tw/list-trade reachable but full content not obtained. Neither fund is declared integrated. No host update or schedule change needed for this release.

## 2026-09-24 — schedule diagnostics, seventh adapter and backtest update

- Site code adds optional 00992A Capital source 500, with exact fund/URL checks and expanded-table requirement. No real 00992A snapshot has been captured in this release. Existing six-fund hosts remain compatible; other ETFs are explicitly pending in the directory.
- `collector/run.mjs` records sync/browser/collect/market_prices/publish/finished or fatal in `state/task-status.json`. Weekday 21:30 stale domestic holdings return exit 5 after publication; this is a date target, not an exchange-holiday calendar. Failed issuers continue to preserve older data.
- Host price refresh appends TWSE/TPEx prices, bounded to two workers/five minutes and current/prior months. Prior rows and corporate actions cannot be rewritten by signed daily commits. Earlier history gaps, failures and deferred requests remain visible. Dividends, splits and constituent corporate actions are not refreshed by this patch.
- Strategy adds adverse fixed slippage, previous-session volume capacity and OHLC fill bounds, 70/30 fixed-parameter retrospective holdout and cost sensitivity. Still not a walk-forward optimizer or a complete adjusted total-return stock strategy. Primary reference links are in the ETF return tab.
- `/repair-collector.ps1` is a concrete host handoff: logs and backs up only AlphaFlow Observation Collector, verifies expected WSL action and Taipei timezone, installs hash-pinned code patch, sets 21:30 plus missed-run recovery / 30-minute retry (3) / wake, and tests the actual task action. Windows must remain signed in for its existing Interactive principal. No legacy task/app/DB touched.
- HOST ACTION PENDING. No Windows diagnostic result or newly signed daily data has yet confirmed the reported 21:30 failure cause or repaired unattended operation. Do not confuse code deployment, manually triggering the task, and a later genuinely timed run.

# Independent daily collector — Windows / WSL host

No AI calls, model key, paid API or subscription is required. The user's always-on
Windows machine runs the existing WSL distribution; the new isolated directory is
`~/alphaflow-observation-collector`. The legacy AlphaFlow app, database and task are
not modified. Installation does not start a background job until a real supervised
collection and verified website update pass.

## Prepare, pair, then activate

1. Run the supplied `install-collector.ps1` in Windows PowerShell. It downloads the
   collector package from the existing Site, prepares an isolated WSL directory,
   uses Node 22+ (or downloads an isolated Node 22 runtime from nodejs.org and checks
   its SHA-256), installs pinned Playwright and Chromium, and checks browser launch.
   Missing native browser libraries stop preparation; no sudo packages are installed.
2. Return only the `ALPHAFLOW_PUBLIC_KEY=...` line. It is a public verification key.
   Never paste, upload or commit `state/private-key.json`.
   Configure the decoded public JWK as the Site's `COLLECTOR_PUBLIC_JWK` environment
   variable and deploy the saved version to apply it. Confirm kty=EC, crv=P-256,
   key_ops=[verify], valid x/y coordinates, and no private d field.
3. Run the saved installer with `-Activate`. It syncs current public data, checks
   all six sources, signs/stages/commits the dataset, and verifies every online JSON.
   Only verified publication with at least one successful source check allows
   creation of `AlphaFlow Observation Collector` at 21:30. Partial failures remain
   visible and give daily exit 1; no publication gives 2; all sources failed gives 3.
   An existing task with the same name is never overwritten automatically.

**Windows must stay signed in**, though the screen may be locked. This uses the
interactive account and stores no Windows password. Operation after sign-out or a
reboot without sign-in needs a separately reviewed execution account. Do not claim
this setup covers that case. Windows must use Taipei Standard Time; the installer
never changes the timezone. StartWhenAvailable permits delayed execution after sleep.

## Actual readiness

Publisher/receiver are tested with simulated R2 and real cryptographic signatures.
Shared latest-page selectors were previously exercised live for 00981A and 00990A
only; all six require a supervised run on the selected host. No host key, local
timer or daily execution is activated by the code release. The user must complete
preparation, pairing and activation before claiming unattended operation.

## Data and failure handling

- Reviewed official visible pages only; no hidden APIs, stealth, proxy rotation,
  sign-in automation or CAPTCHA solver. Human-verification stops that host.
- One transient source retry, per-source failures, immutable captures, identity/
  date/completeness checks. A failed source never creates empty holdings.
- Host flock protects sync through publication. An interrupted empty inner lock is
  recovered only after obtaining the outer host lock.
- Existing unpublished snapshots survive sync and failed publication.
- Signed requests expire after five minutes; only the paired host can write.
- R2 uses collector/v1/, separate from user journals and the legacy database.
  Content-addressed files are staged before an atomic conditional pointer update.
  Original snapshot hashes cannot change and historical dates cannot disappear.
- Upload receipts alone are insufficient: the host fetches every JSON and checks
  SHA-256. A concurrent publication rejects the stale base. Lost commit responses
  are reconciled by run ID and content ID.
- Per-file storage is bounded to 10,000 manifest entries and 12 MiB per request.
  Exceeding a bound stops publication and retains local data.
- Reports: docs/collection-runs/. Logs: state/. Last verified publication:
  state/last-verified.json. Nothing is sent by email.

## Daily domestic corporate actions

Each ordinary collector run checks `web/domestic-actions-reviewed.json` before
refreshing market prices. The target is the previous completed Taiwan trading
day until 21:30 Taipei time; after 21:30 an open trading day's results may be
included. Weekends and reviewed closures use the last open day. An unknown
calendar fails safely and leaves the previous coverage in place.

When coverage is behind, the collector requests one complete TWSE TWT49U table
and one TPEx exDailyQ table for the consecutive missing date range. Both must
pass the same source URL, raw SHA-256, schema, date range, row-count and historical
preservation checks used by the reviewed importer. A successful, correctly
shaped empty table is valid evidence of zero events; a generic no-data message,
missing table, HTTP failure or changed schema is not. No retries, credentials,
proxy changes or access-check workarounds are used for these two queries.

Original responses stay in `state/action-evidence/`; no raw source files or host
paths are published. The public dataset carries source URLs and hashes. Existing
events and their reviewed payment/share-delivery metadata are preserved. The
new rows describe ex-right/ex-dividend events only and do not establish payment
dates, share availability dates, capital reductions or a complete total-return
history.

`state/actions-refresh.json`, the run report and published collection status
record `refreshed`, `current` or `failed`, the target and actual coverage dates.
`current` means the saved coverage already meets the target, with no extra
source request. A failure leaves the public dataset unchanged and produces
exit code 7 when no higher-priority overseas/publication failure applies.
Holdings and price publication can still finish while this failure stays visible.

## Site maintenance after activation

Runtime JSON becomes authoritative over bundled JSON. Feature releases must preserve
it. For deliberate data corrections, reconcile the active manifest first; a new code
deployment does not replace the live dataset. Use signed data publication and verify
its content ID. Code rollback does not roll back committed holdings. Do not remove
the public key merely to hide newer data; rotate it deliberately if the host key is lost.

The AI task is a temporary fallback before activation. Pause it after a real host run
passes, to avoid competing writers. Never alter the legacy AlphaFlow Windows task.

## Host deadline audit (no AI model)

`bash collector/host-audit.sh --read-only` verifies the published data and saves
evidence without fetching ETF sources or publishing changes. The separate
`--scheduled` mode can make bounded repairs after preserving the cutoff result.
It uses a separate audit lock, and obtains the existing host collection lock only
for recovery. Normal collection times and the legacy application are unchanged.

Install `collector/install-host-audit-windows.ps1` with `-Activate` only after an
actual host acceptance test. The single new **AlphaFlow Observation Audit** task
runs at **00:05 and 08:05 Taipei**. The existing interactive Windows principal is
retained: the PC must be on and signed in; a locked screen is supported. An offline
or signed-out PC cannot meet either cutoff, and late execution is recorded honestly.

The primary cutoff is midnight after the trading day; 08:00 is the final recovery
deadline. Original cutoff results are immutable. Verified publication bytes are
stored by SHA-256 under `state/host-audit/blobs/` and receipts under
`state/publication-journal/`. A GitHub configuration or dispatch request alone does
not prove friend-site completion; the auditor checks official job logs and live
file hashes. No Actions reruns are used merely to manufacture evidence.

Human-readable status is at `state/host-audit/latest.html`, copied by the Windows
launcher to `%LOCALAPPDATA%/AlphaFlowObservationCollector/audit-status.html`.
Detailed attempts, source evidence and recovery records remain on the host.
Exit 0 means the current domestic main-list data and two-site publication were
verified, 2 means attention is required, 3 means the audit could not finish, and
4 means another audit is running. Original missed cutoffs remain in the report
even when current data has recovered.

Recovery replays verified saved official captures first, requests at most three
unrestricted funds once each, refreshes only missing quotes, and respects the
00406A third-party intake's six-hour minimum interval. Known restricted CTBC and
Cathay pages are not hit again. Unknown dates, immutable history conflicts or
unavailable sources remain explicit manual-attention items. Third-party dates
stay provisional and never enter official history, cost or backtests. The reviewed
calendar currently covers 2026; an unreviewed year produces an incomplete audit.

References:
https://playwright.dev/docs/library
https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
https://learn.microsoft.com/powershell/module/scheduledtasks/register-scheduledtask

## Bounded Capital historical backfill

Run `bash collector/run-backfill.sh` after applying the reviewed patch. It targets
September 16, 17, 18 and 21 only; no daily task is changed. Exit 0 means all four
are saved and publication verified; 1 means partial acquisition with verified
publication; 2 means publication not verified; 4 means another host run holds the
lock. Backfill does not claim a fresh latest-source check or scheduled trigger.
