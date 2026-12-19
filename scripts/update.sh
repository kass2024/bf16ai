#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
if [[ $# != 2 || "$1" != --tested-gateway || ! "$2" =~ ^(docker.io/)?calciumion/new-api@sha256:[a-f0-9]{64}$ ]]; then
    printf 'Usage: %s --tested-gateway calciumion/new-api@sha256:...\n' "$0" >&2
    exit 2
fi
exec 9>/run/lock/flashapi-update.lock
flock -n 9
existing=$(docker compose images gateway --format json | python3 -c 'import json, sys; print(json.load(sys.stdin)[0]["ID"])')
previous=$(docker image inspect --format '{{index .RepoDigests 0}}' "$existing")
[[ "$previous" =~ ^(docker.io/)?calciumion/new-api@sha256:[a-f0-9]{64}$ ]]
install -d -m 0700 /var/backups/flashapi/releases
dump=$(bash scripts/backup.sh)
umask 077
printf '%s\n%s\n' "$previous" "$dump" > /var/backups/flashapi/releases/previous
docker pull "$2"
env_new=$(mktemp .env.XXXXXX)
trap 'rm -f -- "$env_new"' EXIT
awk '!/^GATEWAY_IMAGE=/' .env > "$env_new"
printf 'GATEWAY_IMAGE=%s\n' "$2" >> "$env_new"
mv -T -- "$env_new" .env
docker compose up -d --wait --wait-timeout 240 gateway
bash scripts/healthcheck.sh
