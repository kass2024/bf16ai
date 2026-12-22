BEGIN;
SELECT pg_advisory_xact_lock(2026121907);

ALTER TABLE flashops.payment_order ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'KES';
ALTER TABLE flashops.payment_order ADD COLUMN IF NOT EXISTS stripe_session_id text;
ALTER TABLE flashops.payment_order ADD COLUMN IF NOT EXISTS stripe_payment_intent text;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_order_currency_check') THEN
        ALTER TABLE flashops.payment_order
            ADD CONSTRAINT payment_order_currency_check CHECK (currency IN ('KES', 'USD', 'RWF'));
    END IF;
    ALTER TABLE flashops.payment_order DROP CONSTRAINT IF EXISTS payment_order_method_check;
    ALTER TABLE flashops.payment_order
        ADD CONSTRAINT payment_order_method_check CHECK (method IN ('simulated', 'daraja', 'manual', 'stripe', 'momo'));
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_order_stripe_session_key') THEN
        ALTER TABLE flashops.payment_order
            ADD CONSTRAINT payment_order_stripe_session_key UNIQUE (stripe_session_id);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS flashops.stripe_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT false,
    publishable_key text NOT NULL DEFAULT '',
    secret_encrypted bytea,
    webhook_secret_encrypted bytea,
    unit_amount_minor integer NOT NULL DEFAULT 100 CHECK (unit_amount_minor BETWEEN 50 AND 100000),
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by bigint
);
INSERT INTO flashops.stripe_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

COMMIT;
