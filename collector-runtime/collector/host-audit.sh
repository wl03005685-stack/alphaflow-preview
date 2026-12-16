#!/usr/bin/env bash
set -euo pipefail
umask 077

AF_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AF_ROOT"
test -f .alphaflow-collector-install
if [[ $# -ne 1 || ( "$1" != '--scheduled' && "$1" != '--read-only' ) ]]; then
  echo 'Usage: collector/host-audit.sh --scheduled | --read-only' >&2
  exit 64
fi
AF_MODE="$1"
mkdir -p state/host-audit

# This lock is independent from collection. Never hold host-run.lock here:
# the Node auditor delegates bounded recovery to the existing run-host.sh.
exec 9>state/host-audit/audit.lock
if ! flock -n 9; then
  echo 'Another observation audit is active; no duplicate audit started.' >&2
  exit 4
fi

AF_NODE="$(cat state/node-path)"
case "$AF_NODE" in /*) ;; *) echo 'Expected an absolute installed Node path.' >&2; exit 78 ;; esac
test -x "$AF_NODE"
test -r collector/host-audit.mjs
export PATH="$(dirname -- "$AF_NODE"):$PATH"
AF_LOG="state/host-audit/launcher-$(date -u +%Y%m%dT%H%M%SZ)-$$.log"

set +e
"$AF_NODE" collector/host-audit.mjs --root "$AF_ROOT" "$AF_MODE" 2>&1 | tee "$AF_LOG"
AF_PIPE_STATUS=("${PIPESTATUS[@]}")
set -e
if [[ ${AF_PIPE_STATUS[1]} -ne 0 ]]; then
  echo 'The audit launcher could not preserve its complete output.' >&2
  exit 74
fi
exit "${AF_PIPE_STATUS[0]}"
