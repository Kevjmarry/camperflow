-- Rollback for migration 206: season-limited codes checked by the pickup day again (204), and a %
-- code saves its % again. Swaps the patches back in place (one match each), then drops the
-- 4-argument helper.
BEGIN;

DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 1,
       'public\.discount_season_ok\(v_r\.company_id, v_d\.season_ids, v_r\.pickup_date, v_r\.return_date\)',
       'public.discount_season_ok(v_r.company_id, v_d.season_ids, v_r.pickup_date)'),
      ('public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 2,
       'discount_percent = CASE WHEN v_d\.value_type = ''percent'' AND cardinality\(coalesce\(v_d\.season_ids, ''\{\}''\)\) = 0 THEN v_d\.value END',
       'discount_percent = CASE WHEN v_d.value_type = ''percent'' THEN v_d.value END'),
      ('public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)', 1,
       'public\.discount_season_ok\(v_r\.company_id, v_d\.season_ids, v_r\.pickup_date, v_r\.return_date\)',
       'public.discount_season_ok(v_r.company_id, v_d.season_ids, v_r.pickup_date)')
    ) AS t(fn, step, pat, rep)
    ORDER BY fn, step
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    SELECT count(*) INTO n FROM regexp_matches(def, item.pat, 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION 'Rollback 206, % (step %): expected exactly one match, found %', item.fn, item.step, n;
    END IF;
    EXECUTE regexp_replace(def, item.pat, item.rep);
  END LOOP;
END
$$;

DROP FUNCTION IF EXISTS public.discount_season_ok(uuid, uuid[], date, date);

COMMIT;
