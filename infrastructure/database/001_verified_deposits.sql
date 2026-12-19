BEGIN;
SELECT pg_advisory_xact_lock(2026121901);
CREATE SCHEMA IF NOT EXISTS flashpay;

CREATE TABLE IF NOT EXISTS flashpay.verified_deposit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
    provider_receipt text NOT NULL CHECK (provider_receipt ~ '^[A-Z0-9]{8,20}$'),
    customer_reference text NOT NULL CHECK (customer_reference ~ '^[A-Za-z0-9_-]{1,32}$'),
    checkout_request_id text CHECK (checkout_request_id ~ '^[A-Za-z0-9_-]{1,128}$'),
    amount_kes_minor bigint NOT NULL CHECK (amount_kes_minor BETWEEN 1 AND 100000000000),
    verification_source text NOT NULL CHECK (verification_source IN ('merchant_statement', 'daraja_reconciliation')),
    verification_reference text NOT NULL CHECK (length(verification_reference) BETWEEN 1 AND 120),
    verified_by text NOT NULL CHECK (length(verified_by) BETWEEN 1 AND 80),
    verified_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (environment, provider_receipt),
    UNIQUE (environment, checkout_request_id)
);

-- Retried receipts return the original deposit id. A receipt with disagreeing
-- customer, amount, checkout or verification evidence requires reconciliation.
CREATE OR REPLACE FUNCTION flashpay.record_verified_deposit(
    p_environment text, p_receipt text, p_customer text, p_checkout text,
    p_amount bigint, p_source text, p_verification_reference text, p_actor text
) RETURNS bigint LANGUAGE plpgsql SET search_path = pg_catalog, flashpay AS $$
DECLARE
    deposit_id bigint;
BEGIN
    INSERT INTO flashpay.verified_deposit AS previous (
        environment, provider_receipt, customer_reference, checkout_request_id,
        amount_kes_minor, verification_source, verification_reference, verified_by
    ) VALUES (
        p_environment, upper(trim(p_receipt)), p_customer, p_checkout,
        p_amount, p_source, p_verification_reference, p_actor
    )
    ON CONFLICT (environment, provider_receipt) DO UPDATE
        SET provider_receipt = previous.provider_receipt
        WHERE previous.customer_reference = EXCLUDED.customer_reference
          AND previous.checkout_request_id IS NOT DISTINCT FROM EXCLUDED.checkout_request_id
          AND previous.amount_kes_minor = EXCLUDED.amount_kes_minor
          AND previous.verification_source = EXCLUDED.verification_source
          AND previous.verification_reference = EXCLUDED.verification_reference
    RETURNING id INTO deposit_id;
    IF deposit_id IS NULL THEN
        RAISE EXCEPTION 'Existing deposit disagrees with the supplied verification evidence'
            USING ERRCODE = '23505';
    END IF;
    RETURN deposit_id;
END
$$;

CREATE OR REPLACE VIEW flashpay.daily_verified_deposits AS
SELECT (verified_at AT TIME ZONE 'Africa/Nairobi')::date AS nairobi_date,
       environment, count(*) AS deposits, sum(amount_kes_minor) AS amount_kes_minor
FROM flashpay.verified_deposit
GROUP BY 1, 2;

REVOKE ALL ON SCHEMA flashpay FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA flashpay FROM PUBLIC;
COMMIT;
