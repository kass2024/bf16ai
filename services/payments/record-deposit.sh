#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/../.."
if [[ $# != 5 ]]; then
    printf 'Usage: %s SANDBOX_RECEIPT CUSTOMER_REFERENCE AMOUNT_MINOR STATEMENT_REFERENCE OPERATOR\n' "$0" >&2
    exit 2
fi
# Sandbox only until end-to-end wallet settlement and operator authorization are verified.
docker compose exec -T postgres psql --no-psqlrc --username=flashapi --dbname=flashapi \
    --set=ON_ERROR_STOP=1 --set=receipt="$1" --set=customer="$2" --set=amount="$3" \
    --set=statement="$4" --set=actor="$5" <<'SQL'
SELECT flashpay.record_verified_deposit(
    'sandbox', :'receipt', :'customer', NULL, :'amount'::bigint,
    'merchant_statement', :'statement', :'actor'
) AS deposit_id;
SQL
