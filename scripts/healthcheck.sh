#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
[[ "$(getenforce)" == Enforcing ]]
for unit in firewalld docker nginx; do
    systemctl is-active --quiet "$unit"
done
for service in postgres redis gateway operations gateway-ingress; do
    container=$(docker compose ps -q "$service")
    [[ -n "$container" && "$(docker inspect --format '{{.State.Health.Status}}' "$container")" == healthy ]]
done
curl -fsS --max-time 8 http://127.0.0.1:8008/api/status |
    python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("success") else 1)'
curl -fsS --max-time 8 http://127.0.0.1:8010/healthz >/dev/null
if [[ -s /etc/letsencrypt/live/bf16.tech/fullchain.pem ]]; then
    openssl x509 -checkend 1814400 -noout -in /etc/letsencrypt/live/bf16.tech/fullchain.pem
    curl -fsS --max-time 8 --resolve bf16.tech:443:127.0.0.1 https://bf16.tech/ >/dev/null
fi
root_percent=$(df -P / | awk 'NR == 2 {gsub(/%/, "", $5); print $5}')
mem_available_kb=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
[[ "$root_percent" -lt 85 && "$mem_available_kb" -gt 196608 ]]
printf 'Healthy. Root disk %s%% used, RAM %s KiB available.\n' "$root_percent" "$mem_available_kb"
