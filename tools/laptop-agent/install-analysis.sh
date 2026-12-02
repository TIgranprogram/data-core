#!/usr/bin/env bash
set -Eeuo pipefail
src=${1:?source directory}
install -d -m 0755 /opt/datacore-lab-analysis
install -m 0644 "$src/analysis-proxy.py" /opt/datacore-lab-analysis/analysis-proxy.py
if [[ ! -s /etc/datacore-lab-analysis.env ]]; then
  umask 077
  printf 'LAB_ANALYSIS_TOKEN=%s\n' "$(openssl rand -hex 32)" > /etc/datacore-lab-analysis.env
fi
chmod 600 /etc/datacore-lab-analysis.env
cat > /etc/systemd/system/datacore-lab-analysis.service <<'EOF'
[Unit]
Description=Restricted local QA analysis adapter
After=libvirtd.service ollama.service
Wants=libvirtd.service ollama.service
[Service]
User=ollama
EnvironmentFile=/etc/datacore-lab-analysis.env
ExecStart=/usr/bin/python3 /opt/datacore-lab-analysis/analysis-proxy.py
Restart=on-failure
RestartSec=15
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now datacore-lab-analysis.service
systemctl restart datacore-lab-analysis.service
