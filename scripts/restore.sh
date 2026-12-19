#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
if [[ $# != 2 || "$1" != --verify ]]; then
    printf 'Usage: %s --verify /var/backups/flashapi/postgres/flashapi-*.dump\n' "$0" >&2
    exit 2
fi
dump=$(realpath -e -- "$2")
[[ "$(dirname -- "$dump")" == /var/backups/flashapi/postgres ]]
[[ "$(basename -- "$dump")" =~ ^flashapi-[0-9TZ.]+[.]dump$ ]]
[[ -f "$dump.sha256" ]]
(cd -- "$(dirname -- "$dump")" && sha256sum --check --status -- "${dump##*/}.sha256")
scratch="flashapi_verify_$(openssl rand -hex 8)"
pg() { docker compose exec -T postgres "$@"; }
pg createdb --username=flashapi --template=template0 "$scratch"
trap 'pg dropdb --username=flashapi --if-exists "$scratch"' EXIT
pg pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
    --username=flashapi --dbname="$scratch" - < "$dump"
pg psql --no-psqlrc --set=ON_ERROR_STOP=1 --username=flashapi --dbname="$scratch" --tuples-only \
    --command="SELECT 'Restored application tables: ' || COUNT(*) FROM pg_tables WHERE schemaname = 'public';" \
    --command="SELECT 'Restored users: ' || COUNT(*) FROM public.users;"
