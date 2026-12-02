#!/usr/bin/env bash
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin
export EDGE=/usr/bin/google-chrome
export DESIGN_BROWSER=/usr/bin/google-chrome
export DC_BACKUPS=/home/lab/datacore-backups
phase=disk
finish() {
  rc=$?
  if [[ "$phase" != complete ]]; then
    node /opt/datacore-lab-agent/agent.mjs infrastructure "$phase" "$rc" || true
  fi
}
trap finish EXIT
node -e 'const s=require("fs").statfsSync("/home/lab/data-core");if(Number(s.bavail)*Number(s.bsize)<20*1073741824){console.error("Недостаточно свободного места для нового стенда");process.exit(1)}'
phase=sync
node /opt/datacore-lab-agent/sync.mjs
cd /home/lab/data-core
phase=runtime
sudo -n /bin/bash /opt/datacore-lab-agent/ensure-node.sh
phase=controller-selftest
node --test /opt/datacore-lab-agent/policy.test.mjs /opt/datacore-lab-agent/sync.test.mjs
phase=dependencies
pnpm --dir backend install --frozen-lockfile
npm ci --prefix tools/design-checks --ignore-scripts --no-audit --no-fund
phase=night
set +e
node tools/dc.mjs night
night=$?
set -e
phase=audits
set +e
node /opt/datacore-lab-agent/agent.mjs after-run
extra=$?
set -e
phase=complete
if [[ "$night" != 0 ]]; then exit "$night"; fi
exit "$extra"
