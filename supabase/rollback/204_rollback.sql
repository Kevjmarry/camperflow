-- Rollback for migration 204: no season limit on discounts. Takes the season parts back out of the
-- four live discount functions (in place, one match each), then drops the helper, the triggers,
-- their functions and the column. Discounts then fit every trip again, as before 204.
BEGIN;

DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.get_widget_discounts(uuid)',
       ',\s*''season_ids'',\s*to_jsonb\(d\.season_ids\)\)',
       ')'),
      ('public.check_discount_code(uuid, text)',
       ',\s*''season_ids'',\s*to_jsonb\(d\.season_ids\),\s*''season_names'',\s*\(SELECT coalesce\(jsonb_agg\(s\.name ORDER BY s\.name\),\s*''\[\]''::jsonb\) FROM public\.rate_seasons s WHERE s\.company_id = d\.company_id AND s\.id = ANY \(d\.season_ids\)\)\)',
       ')'),
      ('public.apply_request_discount(uuid, uuid, uuid, numeric, text)',
       '\s*OR NOT public\.discount_season_ok\(v_r\.company_id, v_d\.season_ids, v_r\.pickup_date\)',
       ''),
      ('public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)',
       '\s*OR NOT public\.discount_season_ok\(v_r\.company_id, v_d\.season_ids, v_r\.pickup_date\)',
       '')
    ) AS t(fn, pat, rep)
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    SELECT count(*) INTO n FROM regexp_matches(def, item.pat, 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION 'Rollback 204, %: expected exactly one match, found %', item.fn, n;
    END IF;
    EXECUTE regexp_replace(def, item.pat, item.rep);
  END LOOP;
END
$$;

DROP FUNCTION IF EXISTS public.discount_season_ok(uuid, uuid[], date);
DROP TRIGGER IF EXISTS rate_seasons_forget_in_discounts ON public.rate_seasons;
DROP FUNCTION IF EXISTS public.rate_seasons_forget_in_discounts();
DROP TRIGGER IF EXISTS discounts_check_seasons ON public.discounts;
DROP FUNCTION IF EXISTS public.discounts_check_seasons();
ALTER TABLE public.discounts DROP COLUMN IF EXISTS season_ids;

COMMIT;
