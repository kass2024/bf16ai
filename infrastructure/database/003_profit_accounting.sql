BEGIN;
SELECT pg_advisory_xact_lock(2026121904);

CREATE TABLE IF NOT EXISTS flashops.price_revision (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider_slug text NOT NULL REFERENCES flashops.provider(slug),
    schedule text NOT NULL CHECK (schedule IN ('flat','deepseek')),
    retail_policy text NOT NULL CHECK (retail_policy IN ('fixed','markup')),
    markup_percent numeric(12,6) CHECK (markup_percent BETWEEN 0 AND 10000),
    peak jsonb NOT NULL,
    offpeak jsonb NOT NULL,
    retail jsonb NOT NULL,
    source text NOT NULL CHECK (length(source) BETWEEN 4 AND 240),
    changed_by bigint,
    effective_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_revision_lookup ON flashops.price_revision(provider_slug,id DESC);

CREATE TABLE IF NOT EXISTS flashops.billing_calendar (
    holiday date PRIMARY KEY,
    source text NOT NULL
);
CREATE TABLE IF NOT EXISTS flashops.billing_calendar_year (
    year smallint PRIMARY KEY CHECK (year BETWEEN 2026 AND 2100),
    source text NOT NULL
);

CREATE TABLE IF NOT EXISTS flashops.request_finance (
    correlation text PRIMARY KEY CHECK (correlation ~ '^[a-f0-9]{32}$'),
    provider_slug text NOT NULL REFERENCES flashops.provider(slug),
    price_revision_id bigint REFERENCES flashops.price_revision(id),
    channel_id bigint,
    mode text NOT NULL CHECK (mode IN ('testing','commercial')),
    kind text NOT NULL CHECK (kind IN ('fixture','openai')),
    model text NOT NULL,
    pricing_period text NOT NULL CHECK (pricing_period IN ('flat','peak','offpeak','peak-calendar-pending')),
    wholesale_rates jsonb NOT NULL,
    retail_rates jsonb NOT NULL,
    started_at timestamptz NOT NULL,
    completed_at timestamptz,
    outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','measured','usage-missing','upstream-error')),
    provider_request_id text,
    input_tokens bigint,
    cached_tokens bigint,
    output_tokens bigint,
    rated_cost_usd numeric(24,14),
    retail_list_usd numeric(24,14),
    CHECK (input_tokens >= 0 AND cached_tokens BETWEEN 0 AND input_tokens AND output_tokens >= 0)
);
CREATE INDEX IF NOT EXISTS finance_requests_period ON flashops.request_finance(mode,started_at);
CREATE INDEX IF NOT EXISTS finance_requests_provider_day ON flashops.request_finance(provider_slug,started_at);

CREATE TABLE IF NOT EXISTS flashops.finance_fx (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kes_per_usd numeric(14,4) NOT NULL CHECK (kes_per_usd > 0 AND kes_per_usd <= 10000),
    effective_at timestamptz NOT NULL UNIQUE,
    source text NOT NULL,
    changed_by bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS flashops.finance_entry (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mode text NOT NULL CHECK (mode IN ('testing','commercial')),
    kind text NOT NULL CHECK (kind IN ('statement','request_cost','payment_fee','hosting','operating')),
    effective_day date NOT NULL,
    amount numeric(20,8) NOT NULL CHECK (amount >= 0),
    currency text NOT NULL CHECK (currency IN ('USD','KES')),
    amount_usd numeric(24,14) NOT NULL CHECK (amount_usd >= 0),
    fx_id bigint REFERENCES flashops.finance_fx(id),
    provider_slug text REFERENCES flashops.provider(slug),
    correlation text REFERENCES flashops.request_finance(correlation),
    order_id uuid REFERENCES flashops.payment_order(order_id),
    reference text NOT NULL CHECK (length(reference) BETWEEN 4 AND 160),
    recorded_by bigint NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (mode,kind,reference),
    CHECK ((kind='statement')=(provider_slug IS NOT NULL)),
    CHECK ((kind='request_cost')=(correlation IS NOT NULL)),
    CHECK ((kind='payment_fee')=(order_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS finance_statement_period ON flashops.finance_entry(mode,provider_slug,effective_day) WHERE kind='statement';
CREATE UNIQUE INDEX IF NOT EXISTS finance_confirmed_request ON flashops.finance_entry(correlation) WHERE kind='request_cost';
CREATE INDEX IF NOT EXISTS finance_entry_period ON flashops.finance_entry(mode,effective_day);
CREATE INDEX IF NOT EXISTS finance_native_request_match ON public.logs(upstream_request_id,channel_id) WHERE type=2;

CREATE TABLE IF NOT EXISTS flashops.finance_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    min_margin numeric(8,4) CHECK (min_margin BETWEEN 0 AND 100),
    low_balance_usd numeric(20,8) CHECK (low_balance_usd >= 0),
    CHECK (singleton)
);
INSERT INTO flashops.finance_settings (min_margin,low_balance_usd) VALUES (15,5) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS flashops.upstream_balance (
    provider_slug text PRIMARY KEY REFERENCES flashops.provider(slug),
    checked_at timestamptz NOT NULL DEFAULT now(),
    currency text,
    total_balance numeric(20,8),
    topped_up_balance numeric(20,8),
    available boolean,
    check_result text NOT NULL CHECK (check_result IN ('ok','unavailable'))
);

ALTER TABLE flashops.payment_order ADD COLUMN IF NOT EXISTS refunded_at timestamptz;

INSERT INTO flashops.provider
    (slug,kind,display_name,base_url,model,upstream_model,wholesale_input,wholesale_cached,wholesale_output,
     retail_input,retail_cached,retail_output)
VALUES ('deepseek-flash','openai','DeepSeek V4.1 Flash','https://api.deepseek.com','deepseek-flash','deepseek-flash',
        0.30,0.006,1.20,0.60,0.012,2.40)
ON CONFLICT DO NOTHING;

WITH inserted_rate AS (
INSERT INTO flashops.price_revision (provider_slug,schedule,retail_policy,peak,offpeak,retail,source)
SELECT slug,'deepseek','fixed','{"input":"0.30","cached":"0.006","output":"1.20"}',
       '{"input":"0.15","cached":"0.003","output":"0.60"}','{"input":"0.60","cached":"0.012","output":"2.40"}',
       'https://api-docs.deepseek.com/quick_start/pricing/'
FROM flashops.provider p WHERE p.slug='deepseek-flash' AND p.model='deepseek-flash'
AND NOT EXISTS (SELECT 1 FROM flashops.price_revision r WHERE r.provider_slug=p.slug)
RETURNING provider_slug
)
UPDATE flashops.provider p SET wholesale_input=0.30,wholesale_cached=0.006,wholesale_output=1.20,
    retail_input=0.60,retail_cached=0.012,retail_output=2.40,pricing_applied=false
FROM inserted_rate r WHERE p.slug=r.provider_slug;

INSERT INTO flashops.billing_calendar_year VALUES
(2026,'https://en.bjhd.gov.cn/workinginhaidian/supportingservices/publicholidays/202512/t20251211_4797062.shtml'),
(2027,'https://english.beijing.gov.cn/latest/news/202611/t20261109_4937887.html')
ON CONFLICT DO NOTHING;

INSERT INTO flashops.billing_calendar (holiday,source)
SELECT holiday::date,y.source
FROM (VALUES
  (date '2026-01-01',date '2026-01-03'), (date '2026-02-15',date '2026-02-23'),
  (date '2026-04-04',date '2026-04-06'), (date '2026-05-01',date '2026-05-05'),
  (date '2026-06-19',date '2026-06-21'), (date '2026-09-25',date '2026-09-27'),
  (date '2026-10-01',date '2026-10-07'), (date '2027-01-01',date '2027-01-03'),
  (date '2027-02-05',date '2027-02-13'), (date '2027-04-03',date '2027-04-05'),
  (date '2027-05-01',date '2027-05-05'), (date '2027-06-09',date '2027-06-09'),
  (date '2027-09-15',date '2027-09-15'), (date '2027-10-01',date '2027-10-07')
) AS ranges(start_date,end_date)
CROSS JOIN LATERAL generate_series(start_date::timestamp,end_date::timestamp,interval '1 day') holiday
JOIN flashops.billing_calendar_year y ON y.year=extract(year FROM holiday)
ON CONFLICT DO NOTHING;

COMMIT;
