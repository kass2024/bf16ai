#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
umask 077
[[ "$(getenforce)" == Enforcing ]]
systemctl is-active --quiet firewalld
systemctl is-active --quiet docker

if [[ ! -e .env ]]; then
    secret_file=$(mktemp .env.XXXXXX)
    trap 'rm -f -- "$secret_file"' EXIT
    for name in POSTGRES_PASSWORD REDIS_PASSWORD SESSION_SECRET CRYPTO_SECRET; do
        printf '%s=%s\n' "$name" "$(openssl rand -hex 32)" >> "$secret_file"
    done
    # Creating the final pathname with ln preserves a concurrently created .env.
    ln -- "$secret_file" .env
fi
[[ -f .env && ! -L .env && "$(stat -c '%u:%a' .env)" == "$(id -u):600" ]]
docker compose config --quiet
docker compose pull postgres redis gateway
docker compose up -d --wait --wait-timeout 180 postgres redis
docker compose up -d --wait --wait-timeout 240 gateway
bash scripts/provision-operations.sh
docker compose up -d --build --wait --wait-timeout 120 operations
docker compose up -d --wait --wait-timeout 120 gateway-ingress
docker compose ps
curl --fail --silent --show-error http://127.0.0.1:3000/api/status |
    python3 -c 'import json, sys; r = json.load(sys.stdin); sys.exit(0 if r.get("success") else 1)'
