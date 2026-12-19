#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
umask 077
backup_dir=/var/backups/flashapi/postgres
install -d -m 0700 "$backup_dir"
exec 9>"$backup_dir/.lock"
flock -n 9
stamp=$(date -u +%Y%m%dT%H%M%S.%NZ)
dump="$backup_dir/flashapi-$stamp.dump"
temp=$(mktemp "$backup_dir/.dump.XXXXXX")
checksum=$(mktemp "$backup_dir/.sha256.XXXXXX")
trap 'rm -f -- "$temp" "$checksum"' EXIT

docker compose exec -T postgres sh -ec 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "$temp"
[[ -s "$temp" ]]
docker compose exec -T postgres pg_restore --list < "$temp" >/dev/null
digest=$(sha256sum -- "$temp")
printf '%s  %s\n' "${digest%% *}" "${dump##*/}" > "$checksum"
mv -T -- "$temp" "$dump"
mv -T -- "$checksum" "$dump.sha256"
printf '%s\n' "$dump"
# Backups and checksum sidecars are confined to this root-owned backup directory.
find "$backup_dir" -maxdepth 1 -type f -name 'flashapi-*.dump*' -mtime +14 -delete
