-- Rollback 209: new companies get a 30-day trial again. Trials already started with 60 days keep
-- their end date (change companies.trial_ends_at by hand if wanted).
BEGIN;

DO $do$
DECLARE v_def text; v_n int; fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.set_new_company_trial()', 'public.seed_new_company_addons()'] LOOP
    v_def := pg_get_functiondef(fn::regprocedure);
    SELECT count(*) INTO v_n FROM regexp_matches(v_def, $q$interval '60 days'$q$, 'g');
    IF v_n = 0 THEN RAISE EXCEPTION 'Rollback 209: % has no 60-day interval', fn; END IF;
    EXECUTE replace(v_def, $q$interval '60 days'$q$, $q$interval '30 days'$q$);
  END LOOP;
END
$do$;

COMMIT;
