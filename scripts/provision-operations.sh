#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
umask 077
[[ -f .env && ! -L .env && "$(stat -c '%u:%a' .env)" == "$(id -u):600" ]]
exec 9>/run/lock/flashapi-operations.lock
flock -n 9

for variable in OPS_DB_PASSWORD OPS_ENCRYPTION_KEY OPS_RELAY_TOKEN; do
    if ! grep -q "^$variable=" .env; then
        printf '%s=%s\n' "$variable" "$(openssl rand -hex 32)" >> .env
    fi
done
if [[ -f /root/.flashapi-admin.json ]]; then
    python3 - <<'PY'
from pathlib import Path
import json
import re

path = Path(".env")
text = path.read_text()
if "OPS_ADMIN_USERNAME=" not in text or "OPS_ADMIN_PASSWORD=" not in text:
    data = json.loads(Path("/root/.flashapi-admin.json").read_text())
    username = str(data.get("username") or data.get("email") or "")
    password = str(data.get("password") or "")
    if (not username or not password
            or not re.fullmatch(r"[A-Za-z0-9@._+-]+", username)
            or not re.fullmatch(r"[A-Za-z0-9@._!+-]+", password)):
        raise SystemExit("Cannot provision the administrator settlement login from the bootstrap file.")
    with path.open("a") as handle:
        if "OPS_ADMIN_USERNAME=" not in text:
            handle.write(f"OPS_ADMIN_USERNAME={username}\n")
        if "OPS_ADMIN_PASSWORD=" not in text:
            handle.write(f"OPS_ADMIN_PASSWORD={password}\n")
PY
fi
role_password=$(sed -n 's/^OPS_DB_PASSWORD=//p' .env)
[[ "$role_password" =~ ^[a-f0-9]{64}$ ]]
bash scripts/apply-migrations.sh
{
    printf "\\\\set ops_password %s\n" "$role_password"
    cat <<'SQL'
SELECT 'CREATE ROLE flashops LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='flashops') \gexec
SELECT format('ALTER ROLE flashops PASSWORD %L', :'ops_password') \gexec
GRANT USAGE ON SCHEMA flashops TO flashops;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA flashops TO flashops;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA flashops TO flashops;
GRANT SELECT (id,username,role,status,deleted_at,quota) ON public.users TO flashops;
GRANT SELECT (id,name,base_url,models) ON public.channels TO flashops;
GRANT SELECT (key,value) ON public.options TO flashops;
GRANT SELECT (id, type, channel_id, quota, created_at, user_id, token_id, model_name, request_id, upstream_request_id) ON public.logs TO flashops;
GRANT DELETE ON flashops.billing_calendar TO flashops;
GRANT SELECT (trade_no,status), INSERT (
    user_id,amount,money,trade_no,payment_method,payment_provider,create_time,complete_time,status
) ON public.top_ups TO flashops;
GRANT USAGE ON SEQUENCE public.top_ups_id_seq TO flashops;
SQL
} | docker compose exec -T postgres psql -X -U flashapi -d flashapi -v ON_ERROR_STOP=1

mode=$(sed -n 's/^FLASHAPI_MODE=//p' .env)
case "$mode" in
    ''|testing) ;;
    commercial)
        grep -Fxq 'OPS_COMMERCIAL_INSTANCE=true' .env
        grep -Fxq 'COMPOSE_PROJECT_NAME=flashapi-live' .env
        docker compose exec -T postgres psql -X -U flashapi -d flashapi -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM flashops.launch_gate WHERE install_mode='commercial') THEN
        RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM flashops.payment_order WHERE mode='testing') OR
       EXISTS (SELECT 1 FROM flashops.provider_usage WHERE mode='testing') OR
       EXISTS (SELECT 1 FROM flashops.provider WHERE kind='fixture') OR
       EXISTS (SELECT 1 FROM public.users WHERE role=1) THEN
        RAISE EXCEPTION 'Commercial activation requires a separate database with no test customers or usage';
    END IF;
    UPDATE flashops.launch_gate SET install_mode='commercial';
END $$;
SQL
        ;;
    *) printf 'Invalid FlashAPI mode.\n' >&2; exit 1 ;;
esac
printf 'FlashAPI operations database access verified.\n'
