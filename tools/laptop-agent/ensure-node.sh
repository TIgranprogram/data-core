#!/usr/bin/env bash
# Только детерминированная настройка среды по закреплённым версиям проекта, без LLM.
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin
cd /home/lab/data-core
version=$(python3 - <<'PY'
import re
s=open('.github/workflows/project-guard.yml').read()
v=re.findall(r"node-version:\s*['\"]((?:24|26)\.\d+\.\d+)['\"]",s)
if len(v)!=1: raise SystemExit('Нужна одна закреплённая поддерживаемая версия Node CI')
print(v[0])
PY
)
if [[ "$(node --version)" != "v$version" ]]; then
  install -d -m 0755 /opt/datacore-lab-node-download
  cd /opt/datacore-lab-node-download
  archive="node-v$version-linux-x64.tar.xz"
  curl -fsSL --retry 2 --max-time 120 "https://nodejs.org/dist/v$version/SHASUMS256.txt" -o "$version.SHASUMS256.txt"
  curl -fsSL --retry 2 --max-time 180 "https://nodejs.org/dist/v$version/$archive" -o "$archive"
  awk -v file="$archive" '$2==file' "$version.SHASUMS256.txt" | sha256sum --check --status
  test "$(awk -v file="$archive" '$2==file{n++} END{print n+0}' "$version.SHASUMS256.txt")" = 1
  tar --no-same-owner -xJf "$archive" -C /opt
  if [[ ! -L /usr/local/bin/node ]]; then
    install -d /opt/datacore-lab-previous-node
    install -m 0755 /usr/local/bin/node /opt/datacore-lab-previous-node/node
  fi
  for file in node npm npx; do ln -sfn "/opt/node-v$version-linux-x64/bin/$file" "/usr/local/bin/$file"; done
fi
cd /home/lab/data-core
pnpm_version=$(python3 - <<'PY'
import json,re
v=json.load(open('backend/package.json')).get('packageManager','')
m=re.fullmatch(r'pnpm@((?:9|10)\.\d+\.\d+)',v)
if not m: raise SystemExit('Нужна закреплённая поддерживаемая версия pnpm')
print(m[1])
PY
)
if [[ "$(pnpm --version 2>/dev/null || true)" != "$pnpm_version" ]]; then
  npm install --global --ignore-scripts --prefix "/opt/datacore-lab-pnpm/$pnpm_version" "pnpm@$pnpm_version"
  for file in pnpm pnpx; do ln -sfn "/opt/datacore-lab-pnpm/$pnpm_version/bin/$file" "/usr/local/bin/$file"; done
fi
test "$(node --version)" = "v$version"
test "$(pnpm --version)" = "$pnpm_version"
printf 'Среда CI: Node %s, pnpm %s\n' "$version" "$pnpm_version"
