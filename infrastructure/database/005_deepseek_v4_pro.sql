BEGIN;
SELECT pg_advisory_xact_lock(2026121906);

INSERT INTO flashops.provider
    (slug,kind,display_name,base_url,model,upstream_model,wholesale_input,wholesale_cached,wholesale_output,
     retail_input,retail_cached,retail_output)
VALUES ('deepseek-v4-pro','openai','DeepSeek V4 Pro','https://api.deepseek.com','deepseek-v4-pro','deepseek-v4-pro',
        1.32,0.044,3.96,2.64,0.088,7.92)
ON CONFLICT (slug) DO NOTHING;

WITH inserted_rate AS (
INSERT INTO flashops.price_revision (provider_slug,schedule,retail_policy,peak,offpeak,retail,source)
SELECT slug,'deepseek','fixed','{"input":"1.32","cached":"0.044","output":"3.96"}',
       '{"input":"0.66","cached":"0.022","output":"1.98"}','{"input":"2.64","cached":"0.088","output":"7.92"}',
       'https://api-docs.deepseek.com/quick_start/pricing/'
FROM flashops.provider p WHERE p.slug='deepseek-v4-pro'
AND NOT EXISTS (SELECT 1 FROM flashops.price_revision r WHERE r.provider_slug=p.slug)
RETURNING provider_slug
)
UPDATE flashops.provider p SET wholesale_input=1.32,wholesale_cached=0.044,wholesale_output=3.96,
    retail_input=2.64,retail_cached=0.088,retail_output=7.92
FROM inserted_rate r WHERE p.slug=r.provider_slug;

COMMIT;
