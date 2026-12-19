BEGIN;
-- Synthetic entries for an isolated or rolled-back verification only.
DO $$
DECLARE
    example_user bigint := -500003;
    bad numeric;
BEGIN
    INSERT INTO public.users (id,username,password,role,status,quota)
    VALUES (example_user,'flashfinfixture','disabled-test-fixture',1,1,350000);
    INSERT INTO flashops.payment_order
        (order_id,user_id,mode,method,kes_minor,wallet_units,rate_kes_per_usd,state,credited_at)
    VALUES ('11111111-2222-4111-8222-333333333333',example_user,'commercial','manual',15000,1,150,'credited',
            timestamptz '2026-12-19 08:00:00+00');
    INSERT INTO public.logs (id,user_id,type,quota,created_at,model_name)
    VALUES
       (-450001,example_user,2,70000,extract(epoch from timestamptz '2026-12-19 07:00:00+00'),'mock'),
       (-450002,example_user,2,150000,extract(epoch from timestamptz '2026-12-19 08:00:00+00'),'mock');
    SELECT sum(earned_quota) INTO bad FROM flashops.cash_events WHERE user_id=example_user;
    IF bad IS DISTINCT FROM 150000::numeric THEN
        RAISE EXCEPTION 'Promotional usage was recognized as earned or customer usage was missed';
    END IF;
    SELECT balance INTO bad FROM flashops.cash_events WHERE log_id=-450002;
    IF bad IS DISTINCT FROM 350000::numeric THEN
        RAISE EXCEPTION 'Unused credits were not retained as a liability';
    END IF;
    INSERT INTO public.logs (id,user_id,type,quota,created_at,model_name)
    VALUES (-450003,example_user,2,600000,extract(epoch from timestamptz '2026-12-19 09:00:00+00'),'mock');
    SELECT earned_quota INTO bad FROM flashops.cash_events WHERE log_id=-450003;
    IF bad IS DISTINCT FROM 350000::numeric THEN
        RAISE EXCEPTION 'Earned consumption exceeded the original cash backing';
    END IF;
END $$;
ROLLBACK;
