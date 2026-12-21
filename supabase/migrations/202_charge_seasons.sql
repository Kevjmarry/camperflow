-- 202: season condition on fees, extras and packages (Epic: "Starlink unlimited data" only outside
-- the high season).
--
-- 1. booking_charges.season_ids: the charge applies (fee) or can be booked (extra, package) only
--    when the pickup day is in one of these seasons (rate_seasons of the same company), like the
--    minimum stay. Empty = all year (every existing charge).
-- 2. A trigger refuses seasons of another company (or unknown ids). Plain SECURITY INVOKER: under
--    the staff user's RLS another company's seasons are invisible, so they are refused too.
-- 3. Price lists: get_widget_pricing and get_guest_addon_options also send season_ids with each
--    charge. Patched in place (same method as 192): one match each, else nothing changes.
-- No service-role key. Rollback: supabase/rollback/202_rollback.sql

BEGIN;

-- ── 1. Column ───────────────────────────────────────────────────────────────
ALTER TABLE public.booking_charges
  ADD COLUMN IF NOT EXISTS season_ids uuid[] NOT NULL DEFAULT '{}'
    CONSTRAINT booking_charges_season_ids_max CHECK (cardinality(season_ids) <= 50);

-- ── 2. Same company only ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.booking_charges_check_seasons()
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
REVOKE ALL ON FUNCTION public.booking_charges_check_seasons() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS booking_charges_check_seasons ON public.booking_charges;
CREATE TRIGGER booking_charges_check_seasons
  BEFORE INSERT OR UPDATE OF season_ids, company_id ON public.booking_charges
  FOR EACH ROW EXECUTE FUNCTION public.booking_charges_check_seasons();

-- A deleted season drops out of every charge's list (a charge never points at a missing season).
CREATE OR REPLACE FUNCTION public.rate_seasons_forget_in_charges()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE public.booking_charges
     SET season_ids = array_remove(season_ids, OLD.id)
   WHERE company_id = OLD.company_id AND OLD.id = ANY (season_ids);
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.rate_seasons_forget_in_charges() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS rate_seasons_forget_in_charges ON public.rate_seasons;
CREATE TRIGGER rate_seasons_forget_in_charges
  AFTER DELETE ON public.rate_seasons
  FOR EACH ROW EXECUTE FUNCTION public.rate_seasons_forget_in_charges();

-- ── 3. Price lists send season_ids ──────────────────────────────────────────
DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.get_widget_pricing(uuid)'),
      ('public.get_guest_addon_options(text, uuid)')
    ) AS t(fn)
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    SELECT count(*) INTO n FROM regexp_matches(def, '''unlimited_km'',\s*c\.unlimited_km\)', 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION '%: expected exactly one unlimited_km match, found %; the live definition differs', item.fn, n;
    END IF;
    EXECUTE regexp_replace(def, '''unlimited_km'',\s*c\.unlimited_km\)',
                           '''unlimited_km'', c.unlimited_km, ''season_ids'', to_jsonb(c.season_ids))');
  END LOOP;
END
$$;

COMMIT;
