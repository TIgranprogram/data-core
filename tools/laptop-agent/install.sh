#!/usr/bin/env bash
set -Eeuo pipefail
src=${1:?source directory}
systemctl is-active --quiet datacore-qa.service && { echo 'QA занят; дождитесь завершения'; exit 1; }
install -d -m 0755 /opt/datacore-lab-agent
for file in sync.mjs policy.mjs agent.mjs qa-run.sh ensure-node.sh policy.test.mjs sync.test.mjs; do install -m 0644 "$src/$file" "/opt/datacore-lab-agent/$file"; done
install -d -o lab -g lab -m 0700 /home/lab/reports/laptop-agent
python3 - <<'PY'
import json, os
with open('/home/lab/bootstrap/analysis.token') as f:
    token=f.read().strip()
with open('/etc/datacore-lab-agent.json','w') as f:
    json.dump({'analysisUrl':'http://192.168.122.1:11435/review','analysisToken':token},f)
os.chmod('/etc/datacore-lab-agent.json',0o640)
PY
chown root:lab /etc/datacore-lab-agent.json
install -d /etc/systemd/system/datacore-qa.service.d
cat > /etc/systemd/system/datacore-qa.service.d/20-controller.conf <<'EOF'
[Service]
ExecStart=
ExecStart=/usr/bin/flock /home/lab/.cache/datacore-qa.lock /bin/bash /opt/datacore-lab-agent/qa-run.sh
EOF
cat > /etc/systemd/system/datacore-lab-agent.service <<'EOF'
[Unit]
Description=Data Core observer, findings inbox and GitHub freshness
After=network-online.target docker.service
[Service]
Type=oneshot
User=lab
Group=lab
SupplementaryGroups=docker
Environment=HOME=/home/lab
Environment=PATH=/usr/local/bin:/usr/bin:/bin
WorkingDirectory=/home/lab/data-core
ExecStart=/usr/bin/flock -n -E 75 /home/lab/.cache/datacore-qa.lock /usr/bin/env node /opt/datacore-lab-agent/agent.mjs tick
SuccessExitStatus=75
TimeoutStartSec=60min
Nice=10
MemoryMax=8G
EOF
cat > /etc/systemd/system/datacore-lab-agent.timer <<'EOF'
[Unit]
Description=Watch GitHub and collect QA findings every ten minutes
[Timer]
OnBootSec=3min
OnUnitInactiveSec=10min
RandomizedDelaySec=30
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable datacore-lab-agent.timer
systemctl enable --now datacore-qa.timer
echo 'Контроллер установлен; расписание полного прогона 02:00/14:00 сохранено.'
