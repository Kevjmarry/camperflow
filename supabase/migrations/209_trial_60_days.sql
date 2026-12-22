-- Migration 209: new companies get a 60-day trial (was 30; Kevin, 2026-12-22, against CamperFleet's
-- 3 months). Only new sign-ups: existing trials keep their end date (Kevin: keep them as they are).
-- set_new_company_trial (companies BEFORE INSERT) and seed_new_company_addons (the paid add-ons'
-- trial fallback) are edited in place from their live definitions; each must contain the old
-- interval, otherwise nothing changes. Privileges are kept (CREATE OR REPLACE).
BEGIN;

DO $do$
DECLARE v_def text; v_n int; fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.set_new_company_trial()', 'public.seed_new_company_addons()'] LOOP
    v_def := pg_get_functiondef(fn::regprocedure);
    SELECT count(*) INTO v_n FROM regexp_matches(v_def, $q$interval '30 days'$q$, 'g');
    IF v_n = 0 THEN RAISE EXCEPTION 'Migration 209: % has no 30-day interval', fn; END IF;
    EXECUTE replace(v_def, $q$interval '30 days'$q$, $q$interval '60 days'$q$);
  END LOOP;
END
$do$;

COMMIT;
