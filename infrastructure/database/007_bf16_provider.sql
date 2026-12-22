BEGIN;
SELECT pg_advisory_xact_lock(2026121908);

ALTER TABLE flashops.upstream_balance ADD COLUMN IF NOT EXISTS reserved_usd numeric(20,8);
ALTER TABLE flashops.upstream_balance ADD COLUMN IF NOT EXISTS tier_name text;
ALTER TABLE flashops.upstream_balance ADD COLUMN IF NOT EXISTS concurrency_limit integer;
ALTER TABLE flashops.upstream_balance ADD COLUMN IF NOT EXISTS concurrency_in_use integer;

CREATE TABLE IF NOT EXISTS flashops.bf16_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    base_url text NOT NULL DEFAULT 'https://api.bf16.ai/v1',
    secret_encrypted bytea,
    include_cost boolean NOT NULL DEFAULT true,
    require_resale boolean NOT NULL DEFAULT true,
    markup_percent numeric(12,6) NOT NULL DEFAULT 100 CHECK (markup_percent BETWEEN 0 AND 10000),
    balance_available_usd numeric(20,8),
    balance_reserved_usd numeric(20,8),
    tier_name text,
    concurrency_limit integer,
    concurrency_in_use integer,
    balance_checked_at timestamptz,
    balance_result text,
    last_sync_at timestamptz,
    last_sync_note text,
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by bigint
);
INSERT INTO flashops.bf16_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

INSERT INTO flashops.provider
    (slug,kind,display_name,base_url,model,upstream_model,
     wholesale_input,wholesale_cached,wholesale_output,
     retail_input,retail_cached,retail_output,commercial_reference)
VALUES
    ('bf16-deepseek-v4-1-flash-uncensored','openai','bf16.ai DeepSeek V4.1 Flash 1214 (Uncensored)',
     'https://api.bf16.ai/v1','deepseek/deepseek-v4.1-flash-uncensored',
     'deepseek/deepseek-v4.1-flash-uncensored',0.24,0.045,0.90,0.48,0.09,1.80,
     'bf16.ai catalog commercial_resale_permitted=true'),
    ('bf16-deepseek-v4-1-flash-uncensored-fast','openai','bf16.ai DeepSeek V4.1 Flash 1214 Fast (Uncensored)',
     'https://api.bf16.ai/v1','deepseek/deepseek-v4.1-flash-uncensored-fast',
     'deepseek/deepseek-v4.1-flash-uncensored-fast',0.28,0.055,1.12,0.56,0.11,2.24,
     'bf16.ai catalog commercial_resale_permitted=true'),
    ('bf16-kimi-k3-1-pro-uncensored','openai','bf16.ai Kimi K3.1 Pro (Uncensored)',
     'https://api.bf16.ai/v1','moonshotai/kimi-k3.1-pro-uncensored',
     'moonshotai/kimi-k3.1-pro-uncensored',1.95,0.28,6.90,3.90,0.56,13.80,
     'bf16.ai catalog commercial_resale_permitted=true'),
    ('bf16-qwen4-35b-a3b-uncensored','openai','bf16.ai Qwen4 35B-A3B (Uncensored)',
     'https://api.bf16.ai/v1','qwen/qwen4-35b-a3b-uncensored',
     'qwen/qwen4-35b-a3b-uncensored',0.058,0.02,0.34,0.116,0.04,0.68,
     'bf16.ai catalog commercial_resale_permitted=true'),
    ('bf16-glm-5-3-flash-uncensored','openai','bf16.ai GLM-5.3 Flash Vision (Uncensored)',
     'https://api.bf16.ai/v1','zai-org/glm-5.3-flash-uncensored',
     'zai-org/glm-5.3-flash-uncensored',0.30,0.065,1.12,0.60,0.13,2.24,
     'bf16.ai catalog commercial_resale_permitted=true'),
    ('bf16-glm-5-3-uncensored','openai','bf16.ai GLM-5.3 Flagship (Uncensored)',
     'https://api.bf16.ai/v1','zai-org/glm-5.3-uncensored',
     'zai-org/glm-5.3-uncensored',1.35,0.25,4.20,2.70,0.50,8.40,
     'bf16.ai catalog commercial_resale_permitted=true')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO flashops.price_revision
    (provider_slug,schedule,retail_policy,markup_percent,peak,offpeak,retail,source)
SELECT p.slug,'flat','markup',100,v.peak::jsonb,v.peak::jsonb,v.retail::jsonb,
       'https://api.bf16.ai/v1/models (2026-12-19 snapshot)'
FROM (VALUES
    ('bf16-deepseek-v4-1-flash-uncensored',
     '{"input":"0.24","cached":"0.045","output":"0.90"}',
     '{"input":"0.48","cached":"0.09","output":"1.80"}'),
    ('bf16-deepseek-v4-1-flash-uncensored-fast',
     '{"input":"0.28","cached":"0.055","output":"1.12"}',
     '{"input":"0.56","cached":"0.11","output":"2.24"}'),
    ('bf16-kimi-k3-1-pro-uncensored',
     '{"input":"1.95","cached":"0.28","output":"6.90"}',
     '{"input":"3.90","cached":"0.56","output":"13.80"}'),
    ('bf16-qwen4-35b-a3b-uncensored',
     '{"input":"0.058","cached":"0.02","output":"0.34"}',
     '{"input":"0.116","cached":"0.04","output":"0.68"}'),
    ('bf16-glm-5-3-flash-uncensored',
     '{"input":"0.30","cached":"0.065","output":"1.12"}',
     '{"input":"0.60","cached":"0.13","output":"2.24"}'),
    ('bf16-glm-5-3-uncensored',
     '{"input":"1.35","cached":"0.25","output":"4.20"}',
     '{"input":"2.70","cached":"0.50","output":"8.40"}')
) AS v(slug,peak,retail)
JOIN flashops.provider p ON p.slug=v.slug
WHERE NOT EXISTS (
    SELECT 1 FROM flashops.price_revision r WHERE r.provider_slug=p.slug
);

COMMIT;
