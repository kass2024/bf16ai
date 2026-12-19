#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
if [[ $# != 1 || "$1" != --schema-compatible ]]; then
    printf 'Usage: %s --schema-compatible\nOnly use after confirming the current database schema supports the previous image.\n' "$0" >&2
    exit 2
fi
exec 9>/run/lock/flashapi-update.lock
flock -n 9
read -r previous < /var/backups/flashapi/releases/previous
[[ "$previous" =~ ^(docker.io/)?calciumion/new-api@sha256:[a-f0-9]{64}$ ]]
docker image inspect "$previous" >/dev/null
umask 077
env_new=$(mktemp .env.XXXXXX)
trap 'rm -f -- "$env_new"' EXIT
awk '!/^GATEWAY_IMAGE=/' .env > "$env_new"
printf 'GATEWAY_IMAGE=%s\n' "$previous" >> "$env_new"
mv -T -- "$env_new" .env
docker compose up -d --wait --wait-timeout 240 gateway
bash scripts/healthcheck.sh
