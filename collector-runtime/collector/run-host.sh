#!/usr/bin/env bash
set -euo pipefail
umask 077
AF_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AF_ROOT"
test -f .alphaflow-collector-install
mkdir -p state
exec 9>state/host-run.lock
if ! flock -n 9; then echo 'Another collector run is active.'; exit 4; fi
# flock is released by the OS on process exit, including an interrupted run.
# The inner runner lock is empty; only recover it after obtaining this host lock.
if test -d web/.daily-run-lock; then rmdir web/.daily-run-lock; fi
AF_NODE="$(cat state/node-path)"
test -x "$AF_NODE"
export PATH="$(dirname -- "$AF_NODE"):$PATH"
AF_LOG="state/host-$(date -u +%Y%m%dT%H%M%SZ).log"
# Independent public backup, at most once per six hours; official collection continues on failure.
"$AF_NODE" collector/third-party-00406A/collect.mjs "$AF_ROOT" >> state/third-party-00406A.log 2>&1 || echo 'Third-party backup intake failed; previous valid holdings retained.'
"$AF_NODE" collector/third-party-global.mjs "$AF_ROOT" >> state/third-party-global.log 2>&1 || echo 'Global backup intake failed; previous valid holdings retained.'
"$AF_NODE" collector/run.mjs "$@" 2>&1 | tee "$AF_LOG"
