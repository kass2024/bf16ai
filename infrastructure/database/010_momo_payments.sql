BEGIN;
SELECT pg_advisory_xact_lock(2026121911);

ALTER TABLE flashops.payment_order DROP CONSTRAINT IF EXISTS payment_order_currency_check;
ALTER TABLE flashops.payment_order
    ADD CONSTRAINT payment_order_currency_check CHECK (currency IN ('KES', 'USD', 'RWF'));
ALTER TABLE flashops.payment_order DROP CONSTRAINT IF EXISTS payment_order_method_check;
ALTER TABLE flashops.payment_order
    ADD CONSTRAINT payment_order_method_check CHECK (method IN ('simulated', 'daraja', 'manual', 'stripe', 'momo'));
ALTER TABLE flashops.payment_order ADD COLUMN IF NOT EXISTS momo_transaction_id text;
ALTER TABLE flashops.payment_order ADD COLUMN IF NOT EXISTS momo_reference text;
ALTER TABLE flashops.payment_order ADD COLUMN IF NOT EXISTS momo_phone text;
CREATE UNIQUE INDEX IF NOT EXISTS payment_order_momo_transaction_key
    ON flashops.payment_order(momo_transaction_id) WHERE momo_transaction_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS flashops.momo_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT false,
    server_base_url text NOT NULL DEFAULT 'http://41.186.14.66:443',
    account_id text NOT NULL DEFAULT '',
    auth_key_encrypted bytea,
    bearer_token_encrypted bytea,
    category text NOT NULL DEFAULT 'BIZAO',
    receiver_account_no text NOT NULL DEFAULT '',
    currency text NOT NULL DEFAULT 'RWF' CHECK (currency = 'RWF'),
    country_code text NOT NULL DEFAULT 'rw',
    mno text NOT NULL DEFAULT 'mtn',
    rwf_per_usd numeric(14,4) NOT NULL DEFAULT 1500 CHECK (rwf_per_usd > 0 AND rwf_per_usd <= 100000),
    payment_title text NOT NULL DEFAULT 'FlashAPI prepaid credit' CHECK (length(payment_title) BETWEEN 1 AND 80),
    payment_details text NOT NULL DEFAULT 'Authorized customer wallet top up' CHECK (length(payment_details) BETWEEN 1 AND 120),
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by bigint
);
INSERT INTO flashops.momo_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

COMMIT;
