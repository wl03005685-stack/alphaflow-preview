#!/usr/bin/env bash
set -euo pipefail
umask 077
AF_ARCHIVE="${1:?Installation zip path required}"
AF_ROOT="$HOME/alphaflow-observation-collector"
for AF_CMD in python3 curl tar sha256sum flock; do command -v "$AF_CMD" >/dev/null || { echo "Missing required command: $AF_CMD"; exit 1; }; done
if test -e "$AF_ROOT" && ! test -f "$AF_ROOT/.alphaflow-collector-install"; then
 echo "Refusing to overwrite an existing unrelated directory: $AF_ROOT"; exit 1
fi
mkdir -p "$AF_ROOT"
python3 - "$AF_ARCHIVE" "$AF_ROOT" <<'PY'
import sys, zipfile
from pathlib import Path, PurePosixPath
root=Path(sys.argv[2])
with zipfile.ZipFile(sys.argv[1]) as z:
    for info in z.infolist():
        p=PurePosixPath(info.filename)
        if p.is_absolute() or '..' in p.parts or info.is_dir() or info.file_size>15000000:
            raise ValueError('Unsafe installation entry')
        if p.parts[0] not in ('collector','scripts','server','web') and info.filename != 'docs/overseas-symbol-review.json':
            raise ValueError('Unexpected installation entry')
        target=root.joinpath(*p.parts)
        # Never overwrite prior captures or local mutable data on a reinstall.
        if p.parts[0]=='web' and target.exists():
            continue
        target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes(z.read(info))
(root/'.alphaflow-collector-install').write_text('alphaflow-observation-collector-v1\n')
PY
cd "$AF_ROOT"
mkdir -p state
AF_NODE="$(command -v node || true)"
if test -z "$AF_NODE" || ! "$AF_NODE" -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)'; then
 # Install a private Node runtime without replacing the old app's Node or packages.
 case "$(uname -m)" in x86_64) AF_ARCH=x64;; aarch64) AF_ARCH=arm64;; *) echo 'Unsupported CPU'; exit 1;; esac
 mkdir -p state/runtime-download
 curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o state/runtime-download/SHASUMS256.txt
 AF_TAR="$(awk -v arch="$AF_ARCH" '$2 ~ "^node-v22\\.[0-9]+\\.[0-9]+-linux-" arch "\\.tar\\.xz$" {print $2}' state/runtime-download/SHASUMS256.txt)"
 test -n "$AF_TAR"
 curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 "https://nodejs.org/dist/latest-v22.x/$AF_TAR" -o "state/runtime-download/$AF_TAR"
 (cd state/runtime-download; awk -v name="$AF_TAR" '$2==name' SHASUMS256.txt | sha256sum -c -)
 tar -xJf "state/runtime-download/$AF_TAR" -C state/runtime-download
 AF_NODE="$AF_ROOT/state/runtime-download/${AF_TAR%.tar.xz}/bin/node"
fi
AF_NODE="$(readlink -f "$AF_NODE")"
printf '%s\n' "$AF_NODE" > state/node-path
export PATH="$(dirname -- "$AF_NODE"):$PATH"
npm ci --prefix collector --ignore-scripts --no-audit --no-fund
(cd collector; npx --no-install playwright install chromium)
# A real local launch is required before asking to pair this machine.
"$AF_NODE" --input-type=module -e 'const {chromium}=await import("./collector/node_modules/playwright/index.mjs");const b=await chromium.launch({headless:true});await b.close();console.log("Local browser preflight passed");'
"$AF_NODE" collector/setup.mjs
