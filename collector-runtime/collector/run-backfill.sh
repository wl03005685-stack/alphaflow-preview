#!/usr/bin/env bash
set -euo pipefail
umask 077
AF_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AF_ROOT"
test -f .alphaflow-collector-install
mkdir -p state
exec 9>state/host-run.lock
if ! flock -n 9; then echo 'Daily collection is running; try backfill later.'; exit 4; fi
if test -d web/.daily-run-lock; then rmdir web/.daily-run-lock; fi
AF_NODE="$(cat state/node-path)"
test -x "$AF_NODE"
"$AF_NODE" collector/backfill.mjs "$@" 2>&1 | tee "state/backfill-$(date -u +%Y%m%dT%H%M%SZ).log"
