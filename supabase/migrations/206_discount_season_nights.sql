-- 206: a season-limited discount code (204) counts only the nights inside its seasons (Kevin,
-- 2026-12-22). The code fits when at least one night of the stay (or day, for companies that price
-- per day) is in one of its seasons; the widget and the request route work the amount out on those
-- nights only (lib/booking/pricing.ts), and the other nights pay the normal price.
--
-- 1. discount_season_ok(company, season_ids, pickup, return): any unit date of the stay in one of the
--    seasons' ranges. Nights = pickup … the day before return; per-day companies also count the
--    return day (company_settings.booking_price_unit), as the calculator does.
-- 2. Patched in place (one match each, else nothing changes):
--    - apply_request_discount and apply_request_discounts use the stay, not the pickup day;
--    - apply_request_discount saves no % for a season-limited code, only its amount, so the staff
--      Requests page doesn't put the % back on the whole rental.
-- The 3-argument helper of 204 stays (unused) so the rollback is a plain swap back.
-- No service-role key. Rollback: supabase/rollback/206_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.discount_season_ok(p_company_id uuid, p_season_ids uuid[], p_pickup date, p_return date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT cardinality(coalesce(p_season_ids, '{}')) = 0
      OR EXISTS (
        SELECT 1
          FROM generate_series(
                 p_pickup,
                 greatest(p_pickup,
                   CASE WHEN (SELECT cs.booking_price_unit FROM public.company_settings cs WHERE cs.id = p_company_id) = 'day'
                        THEN p_return ELSE p_return - 1 END),
                 interval '1 day') AS d(day)
          JOIN public.rate_season_ranges r
            ON r.company_id = p_company_id
           AND r.season_id = ANY (p_season_ids)
           AND d.day::date BETWEEN r.start_date AND r.end_date)
$$;
REVOKE ALL ON FUNCTION public.discount_season_ok(uuid, uuid[], date, date) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 1,
       'public\.discount_season_ok\(v_r\.company_id, v_d\.season_ids, v_r\.pickup_date\)',
       'public.discount_season_ok(v_r.company_id, v_d.season_ids, v_r.pickup_date, v_r.return_date)'),
      ('public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 2,
       'discount_percent = CASE WHEN v_d\.value_type = ''percent'' THEN v_d\.value END',
       'discount_percent = CASE WHEN v_d.value_type = ''percent'' AND cardinality(coalesce(v_d.season_ids, ''{}'')) = 0 THEN v_d.value END'),
      ('public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)', 1,
       'public\.discount_season_ok\(v_r\.company_id, v_d\.season_ids, v_r\.pickup_date\)',
       'public.discount_season_ok(v_r.company_id, v_d.season_ids, v_r.pickup_date, v_r.return_date)')
    ) AS t(fn, step, pat, rep)
    ORDER BY fn, step
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    SELECT count(*) INTO n FROM regexp_matches(def, item.pat, 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION '% (step %): expected exactly one match, found %; the live definition differs', item.fn, item.step, n;
    END IF;
    EXECUTE regexp_replace(def, item.pat, item.rep);
  END LOOP;
END
$$;

COMMIT;
