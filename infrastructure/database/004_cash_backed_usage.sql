BEGIN;
SELECT pg_advisory_xact_lock(2026121905);
-- Native quota is denominated in USD at 500,000 points per dollar. Simulated
-- deposits and noncash grants are outside this ledger.
CREATE OR REPLACE VIEW flashops.cash_events AS
WITH funded AS (
    SELECT p.order_id,p.user_id,p.wallet_units,p.credited_at,p.refunded_at,t.complete_time
    FROM flashops.payment_order p
    LEFT JOIN public.top_ups t ON t.trade_no='flashapi-'||replace(p.order_id::text,'-','') AND t.status='success'
    WHERE p.mode='commercial' AND p.credited_at IS NOT NULL
), events AS (
    SELECT user_id,coalesce(to_timestamp(nullif(complete_time,0)),date_trunc('second',credited_at)) AS occurred,
           0 AS priority, order_id::text AS tie, NULL::bigint AS log_id, wallet_units*500000 AS delta
    FROM funded
    UNION ALL
    SELECT l.user_id,to_timestamp(l.created_at),1,lpad(l.id::text,20,'0'),l.id,-l.quota
    FROM public.logs l
    WHERE l.type=2 AND l.quota>0 AND EXISTS (SELECT 1 FROM funded f WHERE f.user_id=l.user_id)
    UNION ALL
    SELECT user_id,refunded_at,2,order_id::text,NULL::bigint,-wallet_units*500000
    FROM funded WHERE refunded_at IS NOT NULL
), raw AS (
    SELECT *,sum(delta) OVER(PARTITION BY user_id ORDER BY occurred,priority,tie
                              ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS prefix
    FROM events
), bounded AS (
    SELECT *,prefix-least(0,min(prefix) OVER(PARTITION BY user_id ORDER BY occurred,priority,tie
                                             ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)) AS balance
    FROM raw
)
SELECT user_id,occurred,priority,tie,log_id,delta,balance,
       CASE WHEN log_id IS NOT NULL THEN least(-delta,
           lag(balance,1,0::numeric) OVER(PARTITION BY user_id ORDER BY occurred,priority,tie))
            ELSE 0::numeric END AS earned_quota
FROM bounded;
CREATE INDEX IF NOT EXISTS finance_settled_cash_user ON flashops.payment_order(user_id,credited_at)
    WHERE mode='commercial' AND credited_at IS NOT NULL;
CREATE OR REPLACE VIEW flashops.native_rate_settings AS
SELECT key,value FROM public.options WHERE key IN
('ModelRatio','CacheRatio','CompletionRatio','GroupRatio','GroupGroupRatio','ModelPrice',
 'QuotaPerUnit','billing_setting.billing_mode');
COMMIT;
