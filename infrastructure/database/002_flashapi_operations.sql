BEGIN;
SELECT pg_advisory_xact_lock(2026121902);
CREATE SCHEMA IF NOT EXISTS flashops;

CREATE TABLE IF NOT EXISTS flashops.launch_gate (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    install_mode text NOT NULL DEFAULT 'testing' CHECK (install_mode IN ('testing','commercial')),
    commercial_reference text,
    commercial_enabled boolean NOT NULL DEFAULT false,
    paid_payments_enabled boolean NOT NULL DEFAULT false,
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by bigint
);
INSERT INTO flashops.launch_gate DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS flashops.provider (
    slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
    kind text NOT NULL CHECK (kind IN ('fixture', 'openai')),
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
    base_url text,
    secret bytea,
    model text NOT NULL UNIQUE,
    upstream_model text NOT NULL,
    wholesale_input numeric(16,8) NOT NULL CHECK (wholesale_input >= 0),
    wholesale_cached numeric(16,8) NOT NULL CHECK (wholesale_cached >= 0),
    wholesale_output numeric(16,8) NOT NULL CHECK (wholesale_output >= 0),
    retail_input numeric(16,8) NOT NULL CHECK (retail_input > 0),
    retail_cached numeric(16,8) NOT NULL CHECK (retail_cached >= 0),
    retail_output numeric(16,8) NOT NULL CHECK (retail_output > 0),
    native_channel_id bigint,
    pricing_applied boolean NOT NULL DEFAULT false,
    commercial_reference text,
    requests_remaining integer NOT NULL DEFAULT 0 CHECK (requests_remaining BETWEEN 0 AND 1000),
    allow_until timestamptz,
    approval_reference text,
    last_result text NOT NULL DEFAULT 'unverified',
    last_checked_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS flashops.provider_usage (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider_slug text NOT NULL REFERENCES flashops.provider,
    mode text NOT NULL CHECK (mode IN ('testing','commercial')),
    model text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('fixture','openai')),
    prompt_tokens bigint NOT NULL CHECK (prompt_tokens >= 0),
    cached_tokens bigint NOT NULL CHECK (cached_tokens BETWEEN 0 AND prompt_tokens),
    completion_tokens bigint NOT NULL CHECK (completion_tokens >= 0),
    measured boolean NOT NULL,
    estimated_wholesale_usd numeric(19,10) NOT NULL,
    list_retail_usd numeric(19,10) NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_usage_recorded_idx ON flashops.provider_usage (recorded_at);

CREATE TABLE IF NOT EXISTS flashops.payment_order (
    order_id uuid PRIMARY KEY,
    user_id bigint NOT NULL,
    mode text NOT NULL CHECK (mode IN ('testing','commercial')),
    method text NOT NULL CHECK (method IN ('simulated','daraja','manual')),
    kes_minor bigint NOT NULL CHECK (kes_minor > 0),
    wallet_units bigint NOT NULL CHECK (wallet_units BETWEEN 1 AND 100),
    rate_kes_per_usd numeric(14,4) NOT NULL CHECK (rate_kes_per_usd > 0),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','initiating','review','verified','credited','failed','refunded')),
    checkout_id text UNIQUE,
    callback_token_hash text UNIQUE,
    receipt text CHECK (receipt ~ '^[A-Z0-9]{8,20}$'),
    observation jsonb,
    evidence text,
    verified_by bigint,
    created_at timestamptz NOT NULL DEFAULT now(),
    credited_at timestamptz,
    refund_reference text,
    UNIQUE (mode, receipt)
);
CREATE INDEX IF NOT EXISTS payment_order_customer_idx ON flashops.payment_order (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS flashops.audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event text NOT NULL,
    actor bigint,
    subject text NOT NULL,
    reference text,
    occurred_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON SCHEMA flashops FROM PUBLIC;
COMMIT;
