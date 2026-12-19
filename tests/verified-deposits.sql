BEGIN;
DO $$
DECLARE
    original bigint;
    retry bigint;
BEGIN
    SELECT flashpay.record_verified_deposit('sandbox', 'TEST00000001', 'synthetic', 'ws_test1',
        10000, 'daraja_reconciliation', 'test_statement_1', 'test') INTO original;
    SELECT flashpay.record_verified_deposit('sandbox', 'test00000001', 'synthetic', 'ws_test1',
        10000, 'daraja_reconciliation', 'test_statement_1', 'retry') INTO retry;
    IF original IS DISTINCT FROM retry THEN
        RAISE EXCEPTION 'Identical retried receipt did not retain its deposit id';
    END IF;
    BEGIN
        PERFORM flashpay.record_verified_deposit('sandbox', 'TEST00000001', 'someone_else', 'ws_test1',
            10000, 'daraja_reconciliation', 'test_statement_1', 'test');
        RAISE EXCEPTION 'Conflicting receipt was accepted';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    BEGIN
        PERFORM flashpay.record_verified_deposit('sandbox', 'TEST00000002', 'synthetic', 'ws_test1',
            10000, 'daraja_reconciliation', 'test_statement_2', 'test');
        RAISE EXCEPTION 'Duplicate checkout was accepted';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    IF (SELECT count(*) FROM flashpay.verified_deposit WHERE id = original AND verified_by = 'test') <> 1 THEN
        RAISE EXCEPTION 'Original verification audit was changed or missing';
    END IF;
END
$$;
ROLLBACK;
