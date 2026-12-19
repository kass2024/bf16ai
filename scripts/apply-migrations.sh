#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
for migration in infrastructure/database/[0-9]*.sql; do
    docker compose exec -T postgres psql --no-psqlrc --set=ON_ERROR_STOP=1 --username=flashapi \
        --dbname=flashapi < "$migration"
done
