#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
[[ -f .env && ! -L .env && "$(stat -c '%u:%a' .env)" == "$(id -u):600" ]]
now=$(date +%s)
docker compose exec -T postgres psql -X -U flashapi -d flashapi -v ON_ERROR_STOP=1 >/dev/null <<SQL
UPDATE public.user_sessions
SET status = 'revoked', revoked_at = $now, revoked_reason = 'expired_cleanup'
WHERE status = 'active' AND expires_at < $now;

WITH ranked AS (
    SELECT s.sid,
           row_number() OVER (
               PARTITION BY s.user_id
               ORDER BY COALESCE(NULLIF(s.last_active_at, 0), s.created_at, 0) DESC, s.created_at DESC, s.sid
           ) AS rn,
           CASE WHEN u.role = 100 THEN 5 ELSE 45 END AS keep_count
    FROM public.user_sessions s
    JOIN public.users u ON u.id = s.user_id
    WHERE s.status = 'active' AND s.expires_at >= $now
)
UPDATE public.user_sessions s
SET status = 'revoked', revoked_at = $now, revoked_reason = 'automatic_session_prune'
FROM ranked r
WHERE s.sid = r.sid AND r.rn > r.keep_count;
SQL
docker compose exec -T postgres psql -X -U flashapi -d flashapi -Atc \
    "SELECT 'Active admin sessions: '||count(*)||', active user sessions: '||(SELECT count(*) FROM public.user_sessions WHERE status='active') FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id WHERE s.status='active' AND u.role=100;"
