BEGIN;
SELECT pg_advisory_xact_lock(2026121912);
ALTER TABLE flashops.momo_settings ADD COLUMN IF NOT EXISTS relay_token_encrypted bytea;
COMMIT;
