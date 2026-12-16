#!/usr/bin/env bash
set -euo pipefail
umask 077
AF_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AF_ROOT"
test -f .alphaflow-collector-install
if [[ $# -ne 1 || "$1" != '--scheduled' ]]; then
  echo 'Usage: collector/run-backups.sh --scheduled' >&2
  exit 64
fi
mkdir -p state/backup-refresh
# Share the existing host lock: no daytime backup can overlap collection or
# the auditor's bounded recovery, and the OS releases the lock after a crash.
exec 9>state/host-run.lock
if ! flock -n 9; then echo 'Another collector run is active; backup refresh skipped.' >&2; exit 4; fi
AF_NODE="$(cat state/node-path)"
case "$AF_NODE" in /*) ;; *) echo 'Expected an absolute installed Node path.' >&2; exit 78 ;; esac
test -x "$AF_NODE"
export PATH="$(dirname -- "$AF_NODE"):$PATH"
AF_LOG="state/backup-refresh/launcher-$(date -u +%Y%m%dT%H%M%SZ)-$$.log"
set +e
{
  # Exactly one bounded call; its existing six-hour guard remains authoritative.
  "$AF_NODE" collector/third-party-00406A/collect.mjs "$AF_ROOT"
  AF_406_STATUS=$?
  if [[ $AF_406_STATUS -ne 0 ]]; then echo "00406A backup intake exit=$AF_406_STATUS; previous valid evidence retained."; fi
  export ALPHAFLOW_BACKUP_00406A_EXIT="$AF_406_STATUS"
  "$AF_NODE" collector/refresh-backups.mjs --root "$AF_ROOT"
  AF_REFRESH_STATUS=$?
  if [[ $AF_REFRESH_STATUS -eq 0 && $AF_406_STATUS -ne 0 ]]; then AF_REFRESH_STATUS=5; fi
  echo "ALPHAFLOW_BACKUP_REFRESH_EXIT=$AF_REFRESH_STATUS"
  exit "$AF_REFRESH_STATUS"
} 2>&1 | tee "$AF_LOG"
AF_PIPE_STATUS=("${PIPESTATUS[@]}")
set -e
if [[ ${AF_PIPE_STATUS[1]} -ne 0 ]]; then
  echo 'The backup launcher could not preserve complete output.' >&2
  exit 74
fi
exit "${AF_PIPE_STATUS[0]}"
