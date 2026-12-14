#!/usr/bin/env bash
# Выкладка с работы: тот же release.sh, что дома, только вход на сервер через VPS (datacore-vm из ~/.ssh/config).
# Запуск из любой папки репо:  bash remote-access/deploy.sh      (флаги release.sh, напр. --data, передаются как есть)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if [[ -v VM || -v KEY || -n "${DC_RELEASE_SSH_CONFIG:-}" ]]; then
  [[ -n "${VM:-}" && -n "${KEY:-}" ]] || { echo "СТОП: укажите VM и KEY вместе"; exit 1; }
else
  VM=datacore-vm
  KEY="$HOME/.ssh/datacore_work"
fi
VM="$VM" KEY="$KEY" exec bash deploy/synology/release.sh "$@"
