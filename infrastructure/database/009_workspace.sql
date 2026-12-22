BEGIN;
SELECT pg_advisory_xact_lock(2026121910);

CREATE TABLE IF NOT EXISTS flashops.customer_profile (
    user_id bigint PRIMARY KEY,
    display_name text NOT NULL DEFAULT '' CHECK (length(display_name) <= 80),
    company text NOT NULL DEFAULT '' CHECK (length(company) <= 120),
    country text NOT NULL DEFAULT '' CHECK (length(country) <= 80),
    billing_email text NOT NULL DEFAULT '' CHECK (length(billing_email) <= 160),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS flashops.referral_code (
    code text PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{6,16}$'),
    user_id bigint NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS flashops.referral_claim (
    referred_user_id bigint PRIMARY KEY,
    referrer_user_id bigint NOT NULL,
    code text NOT NULL REFERENCES flashops.referral_code(code),
    status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','qualified','rewarded','rejected')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS flashops.creator_grant_application (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL,
    platform text NOT NULL CHECK (length(platform) BETWEEN 2 AND 80),
    audience text NOT NULL CHECK (length(audience) BETWEEN 2 AND 120),
    link text NOT NULL CHECK (length(link) BETWEEN 8 AND 300),
    notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
    status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','reviewing','approved','declined')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS creator_grant_user_idx ON flashops.creator_grant_application(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS flashops.gpu_request (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL,
    use_case text NOT NULL CHECK (length(use_case) BETWEEN 5 AND 500),
    model text NOT NULL DEFAULT '' CHECK (length(model) <= 80),
    monthly_budget_usd numeric(12,2) CHECK (monthly_budget_usd >= 0),
    notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
    status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','contacted','provisioned','declined')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gpu_request_user_idx ON flashops.gpu_request(user_id, created_at DESC);

COMMIT;
