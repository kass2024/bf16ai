BEGIN;
SELECT pg_advisory_xact_lock(2026121909);
ALTER DATABASE flashapi SET timezone TO 'UTC';
COMMIT;
