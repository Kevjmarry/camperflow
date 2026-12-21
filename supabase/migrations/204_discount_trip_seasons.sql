-- 204: limit a discount to trips in some seasons (Epic, 2026-12-21: a personal code only for trips
-- outside the high season). "Offer runs from/until" (valid_from/valid_to) stays what it is: the days a
-- request can be sent with the discount. The trip is checked by its pickup day, like the minimum stay
-- and the season condition on charges (202).
--
-- 1. discounts.season_ids: the discount fits only when the pickup day is in one of these seasons
--    (rate_seasons of the same company, any of their date ranges). Empty = all trips (every
--    existing discount, so nothing changes for them).
-- 2. A trigger refuses seasons of another company; a deleted season drops out of every discount.
-- 3. discount_season_ok(company, season_ids, pickup): the one rule, used by the server checks.
-- 4. Patched in place (same method as 193 / 202), one match each, else nothing changes:
--    get_widget_discounts and check_discount_code also send season_ids (check_discount_code also the
--    season names, so the widget can say why a code doesn't fit); apply_request_discount and
--    apply_request_discounts refuse a discount whose seasons don't hold the pickup day.
-- No service-role key. Rollback: supabase/rollback/204_rollback.sql

BEGIN;

-- ── 1. Column ───────────────────────────────────────────────────────────────
ALTER TABLE public.discounts
  ADD COLUMN IF NOT EXISTS season_ids uuid[] NOT NULL DEFAULT '{}'
    CONSTRAINT discounts_season_ids_max CHECK (cardinality(season_ids) <= 50);
-- Seasons are offered for discount codes only (the 4-argument apply_request_discount of 172 has no
-- season check, and it refuses code discounts).
ALTER TABLE public.discounts
  ADD CONSTRAINT discounts_season_ids_code_only CHECK (kind = 'code' OR cardinality(season_ids) = 0);

-- ── 2. Same company only; a deleted season drops out ─────────────────────────
CREATE OR REPLACE FUNCTION public.discounts_check_seasons()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF cardinality(NEW.season_ids) > 0 AND EXISTS (
    SELECT 1 FROM unnest(NEW.season_ids) AS sid
     WHERE NOT EXISTS (SELECT 1 FROM public.rate_seasons s WHERE s.id = sid AND s.company_id = NEW.company_id)
  ) THEN
    RAISE EXCEPTION 'season_ids: every season must belong to the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.discounts_check_seasons() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS discounts_check_seasons ON public.discounts;
CREATE TRIGGER discounts_check_seasons
  BEFORE INSERT OR UPDATE OF season_ids, company_id ON public.discounts
  FOR EACH ROW EXECUTE FUNCTION public.discounts_check_seasons();

CREATE OR REPLACE FUNCTION public.rate_seasons_forget_in_discounts()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE public.discounts
     SET season_ids = array_remove(season_ids, OLD.id)
   WHERE company_id = OLD.company_id AND OLD.id = ANY (season_ids);
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.rate_seasons_forget_in_discounts() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS rate_seasons_forget_in_discounts ON public.rate_seasons;
CREATE TRIGGER rate_seasons_forget_in_discounts
  AFTER DELETE ON public.rate_seasons
  FOR EACH ROW EXECUTE FUNCTION public.rate_seasons_forget_in_discounts();

-- ── 3. The rule: no seasons = every trip; else the pickup day is in one of their ranges ─
-- Called only from the SECURITY DEFINER discount functions below (they run as the owner).
CREATE OR REPLACE FUNCTION public.discount_season_ok(p_company_id uuid, p_season_ids uuid[], p_pickup date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT cardinality(coalesce(p_season_ids, '{}')) = 0
      OR EXISTS (SELECT 1 FROM public.rate_season_ranges r
                  WHERE r.company_id = p_company_id
                    AND r.season_id = ANY (p_season_ids)
                    AND p_pickup BETWEEN r.start_date AND r.end_date)
$$;
REVOKE ALL ON FUNCTION public.discount_season_ok(uuid, uuid[], date) FROM PUBLIC, anon, authenticated;

-- ── 4. Patch the live discount functions in place: one match each ───────────
DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.get_widget_discounts(uuid)', 1,
       '''valid_from'',\s*d\.valid_from,\s*''valid_to'',\s*d\.valid_to\)',
       '''valid_from'', d.valid_from, ''valid_to'', d.valid_to, ''season_ids'', to_jsonb(d.season_ids))'),
      ('public.check_discount_code(uuid, text)', 1,
       '''valid_from'',\s*d\.valid_from,\s*''valid_to'',\s*d\.valid_to\)',
       '''valid_from'', d.valid_from, ''valid_to'', d.valid_to, ''season_ids'', to_jsonb(d.season_ids), ''season_names'', (SELECT coalesce(jsonb_agg(s.name ORDER BY s.name), ''[]''::jsonb) FROM public.rate_seasons s WHERE s.company_id = d.company_id AND s.id = ANY (d.season_ids)))'),
      ('public.apply_request_discount(uuid, uuid, uuid, numeric, text)', 1,
       'OR \(v_d\.vehicle_ids IS NOT NULL AND cardinality\(v_d\.vehicle_ids\) > 0 AND NOT \(v_r\.vehicle_id = ANY \(v_d\.vehicle_ids\)\)\)',
       'OR (v_d.vehicle_ids IS NOT NULL AND cardinality(v_d.vehicle_ids) > 0 AND NOT (v_r.vehicle_id = ANY (v_d.vehicle_ids)))
     OR NOT public.discount_season_ok(v_r.company_id, v_d.season_ids, v_r.pickup_date)'),
      ('public.apply_request_discounts(uuid, uuid, uuid[], numeric, text)', 1,
       'OR \(v_d\.vehicle_ids IS NOT NULL AND cardinality\(v_d\.vehicle_ids\) > 0 AND NOT \(v_r\.vehicle_id = ANY \(v_d\.vehicle_ids\)\)\)',
       'OR (v_d.vehicle_ids IS NOT NULL AND cardinality(v_d.vehicle_ids) > 0 AND NOT (v_r.vehicle_id = ANY (v_d.vehicle_ids)))
       OR NOT public.discount_season_ok(v_r.company_id, v_d.season_ids, v_r.pickup_date)')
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
