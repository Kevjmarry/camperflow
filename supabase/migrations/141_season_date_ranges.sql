-- Migration 141: a season can have several date ranges (season calendar, part 3, PR A).
-- Example: "Low" = 1 Mar–30 Apr and 1–31 Oct, with one price per vehicle as now.
--
-- 1. rate_season_ranges: the date ranges of each season. Ranges of one company may not overlap
--    (this replaces rate_seasons_no_overlap). Existing seasons get their one range copied in.
--    rate_seasons.start_date/end_date stay, as the span of the season's ranges (for sorting).
-- 2. Writes the old way (a season with one start and end date, straight into rate_seasons) still
--    work: a trigger keeps that season's single range in step. save_rate_season() switches it off.
-- 3. save_rate_season(id, name, min_nights, ranges): saves a season and all its ranges in one go.
--    save_season_calendar(seasons): replaces the ranges of several seasons at once (the year
--    calendar), so dates can move between seasons without a half-saved state. Both are
--    SECURITY INVOKER: the caller's RLS applies; only admins/managers can write.
-- 4. get_widget_pricing and get_guest_addon_options list one season entry per range (same id,
--    same shape as before), so the price calculator works unchanged. Both are edited in place
--    from their live definitions: only the seasons list changes.
-- Access as rate_seasons (093): staff read their own company's ranges, admins/managers write them;
-- anon has no access.
-- Rollback: supabase/rollback/141_rollback.sql

BEGIN;

-- ── 1. Ranges ────────────────────────────────────────────────────────────────

CREATE TABLE public.rate_season_ranges (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  season_id   uuid        NOT NULL REFERENCES public.rate_seasons(id) ON DELETE CASCADE,
  start_date  date        NOT NULL,
  end_date    date        NOT NULL,                      -- inclusive
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CONSTRAINT rate_season_ranges_no_overlap EXCLUDE USING gist (
    company_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  )
);
CREATE INDEX idx_rate_season_ranges_season_id ON public.rate_season_ranges(season_id);

ALTER TABLE public.rate_season_ranges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_season_ranges FROM anon;
REVOKE ALL ON public.rate_season_ranges FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rate_season_ranges TO authenticated;

CREATE POLICY rate_season_ranges_staff_select ON public.rate_season_ranges
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY rate_season_ranges_manager_insert ON public.rate_season_ranges
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage()
              AND EXISTS (SELECT 1 FROM public.rate_seasons s WHERE s.id = season_id AND s.company_id = rate_season_ranges.company_id));

CREATE POLICY rate_season_ranges_manager_update ON public.rate_season_ranges
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage()
              AND EXISTS (SELECT 1 FROM public.rate_seasons s WHERE s.id = season_id AND s.company_id = rate_season_ranges.company_id));

CREATE POLICY rate_season_ranges_manager_delete ON public.rate_season_ranges
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

INSERT INTO public.rate_season_ranges (company_id, season_id, start_date, end_date)
SELECT company_id, id, start_date, end_date FROM public.rate_seasons;

-- A season's span may now enclose another season (Low: Mar–Oct around High: Jun–Aug).
ALTER TABLE public.rate_seasons DROP CONSTRAINT rate_seasons_no_overlap;

-- ── 2. Old-style writes keep the single range in step ──────────────────────

CREATE FUNCTION public.rate_seasons_sync_range()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF coalesce(current_setting('camperflow.season_ranges_managed', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.rate_season_ranges (company_id, season_id, start_date, end_date)
    VALUES (NEW.company_id, NEW.id, NEW.start_date, NEW.end_date);
  ELSIF (SELECT count(*) FROM public.rate_season_ranges WHERE season_id = NEW.id) <= 1 THEN
    DELETE FROM public.rate_season_ranges WHERE season_id = NEW.id;
    INSERT INTO public.rate_season_ranges (company_id, season_id, start_date, end_date)
    VALUES (NEW.company_id, NEW.id, NEW.start_date, NEW.end_date);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rate_seasons_sync_range() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER rate_seasons_sync_range
  AFTER INSERT OR UPDATE OF start_date, end_date ON public.rate_seasons
  FOR EACH ROW EXECUTE FUNCTION public.rate_seasons_sync_range();

-- ── 3. Save a season with all its ranges ────────────────────────────────────

CREATE FUNCTION public.save_rate_season(p_id uuid, p_name text, p_min_nights integer, p_ranges jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_id      uuid := p_id;
  v_start   date;
  v_end     date;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_ranges) <> 'array' OR jsonb_array_length(p_ranges) = 0 THEN
    RAISE EXCEPTION 'a season needs at least one date range' USING ERRCODE = '23514';
  END IF;
  SELECT min((r->>'start_date')::date), max((r->>'end_date')::date) INTO v_start, v_end
    FROM jsonb_array_elements(p_ranges) r;

  PERFORM set_config('camperflow.season_ranges_managed', 'on', true);
  IF v_id IS NULL THEN
    INSERT INTO public.rate_seasons (company_id, name, start_date, end_date, min_nights)
    VALUES (v_company, p_name, v_start, v_end, p_min_nights)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.rate_seasons
       SET name = p_name, start_date = v_start, end_date = v_end, min_nights = p_min_nights
     WHERE id = v_id AND company_id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'season not found' USING ERRCODE = 'P0002';
    END IF;
    DELETE FROM public.rate_season_ranges WHERE season_id = v_id AND company_id = v_company;
  END IF;
  INSERT INTO public.rate_season_ranges (company_id, season_id, start_date, end_date)
  SELECT v_company, v_id, (r->>'start_date')::date, (r->>'end_date')::date
    FROM jsonb_array_elements(p_ranges) r;
  PERFORM set_config('camperflow.season_ranges_managed', '', true);
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.save_rate_season(uuid, text, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_rate_season(uuid, text, integer, jsonb) TO authenticated;

-- Calendar: [{ "season_id": uuid, "ranges": [{ "start_date", "end_date" }, ...] }, ...].
-- All listed seasons' ranges are removed first, then the new ones added, so swaps work.
-- A season may end up with no dates (it keeps its prices and its last span).
CREATE FUNCTION public.save_season_calendar(p_seasons jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_item    jsonb;
  v_id      uuid;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_seasons) <> 'array' THEN
    RAISE EXCEPTION 'seasons must be a list' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('camperflow.season_ranges_managed', 'on', true);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_seasons) LOOP
    v_id := (v_item->>'season_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.rate_seasons WHERE id = v_id AND company_id = v_company) THEN
      RAISE EXCEPTION 'season not found' USING ERRCODE = 'P0002';
    END IF;
    DELETE FROM public.rate_season_ranges WHERE season_id = v_id AND company_id = v_company;
  END LOOP;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_seasons) LOOP
    v_id := (v_item->>'season_id')::uuid;
    INSERT INTO public.rate_season_ranges (company_id, season_id, start_date, end_date)
    SELECT v_company, v_id, (r->>'start_date')::date, (r->>'end_date')::date
      FROM jsonb_array_elements(coalesce(v_item->'ranges', '[]'::jsonb)) r;
    UPDATE public.rate_seasons s
       SET start_date = x.lo, end_date = x.hi
      FROM (SELECT min(start_date) AS lo, max(end_date) AS hi FROM public.rate_season_ranges WHERE season_id = v_id) x
     WHERE s.id = v_id AND s.company_id = v_company AND x.lo IS NOT NULL;
  END LOOP;

  PERFORM set_config('camperflow.season_ranges_managed', '', true);
END;
$$;
REVOKE ALL ON FUNCTION public.save_season_calendar(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_season_calendar(jsonb) TO authenticated;

-- ── 4. Public price lists: one season entry per range ──────────────────────

DO $$
DECLARE
  f   regprocedure;
  def text;
  pat constant text := 'FROM\s+public\.rate_seasons\s+s\s+WHERE\s+s\.company_id\s*=\s*([a-z_.]+)\)';
  rep constant text := 'FROM (SELECT ss.id, rr.start_date, rr.end_date, ss.min_nights, rr.company_id FROM public.rate_season_ranges rr JOIN public.rate_seasons ss ON ss.id = rr.season_id) s WHERE s.company_id = \1)';
BEGIN
  FOREACH f IN ARRAY ARRAY['public.get_widget_pricing(uuid)'::regprocedure, 'public.get_guest_addon_options(text, uuid)'::regprocedure] LOOP
    def := pg_get_functiondef(f);
    IF (SELECT count(*) FROM regexp_matches(def, pat, 'g')) <> 1 THEN
      RAISE EXCEPTION '%: expected exactly one seasons list, the live definition differs', f;
    END IF;
    EXECUTE regexp_replace(def, pat, rep);
  END LOOP;
END
$$;

COMMIT;
