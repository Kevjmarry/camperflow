-- Rollback for migration 141. Put the public price lists back to reading rate_seasons, drop the
-- ranges, the save function and the sync trigger, and restore rate_seasons_no_overlap.
-- Seasons with more than one range keep only their span (start of the first to end of the last);
-- if two such spans overlap, restoring the constraint fails: shorten or delete one season first.

BEGIN;

DO $$
DECLARE
  f   regprocedure;
  def text;
  pat constant text := 'FROM \(SELECT ss\.id, rr\.start_date, rr\.end_date, ss\.min_nights, rr\.company_id FROM public\.rate_season_ranges rr JOIN public\.rate_seasons ss ON ss\.id = rr\.season_id\) s WHERE s\.company_id = ([a-z_.]+)\)';
BEGIN
  FOREACH f IN ARRAY ARRAY['public.get_widget_pricing(uuid)'::regprocedure, 'public.get_guest_addon_options(text, uuid)'::regprocedure] LOOP
    def := pg_get_functiondef(f);
    EXECUTE regexp_replace(def, pat, 'FROM public.rate_seasons s WHERE s.company_id = \1)');
  END LOOP;
END
$$;

DROP FUNCTION IF EXISTS public.save_season_calendar(jsonb);
DROP FUNCTION IF EXISTS public.save_rate_season(uuid, text, integer, jsonb);
DROP TRIGGER IF EXISTS rate_seasons_sync_range ON public.rate_seasons;
DROP FUNCTION IF EXISTS public.rate_seasons_sync_range();
DROP TABLE IF EXISTS public.rate_season_ranges;

ALTER TABLE public.rate_seasons ADD CONSTRAINT rate_seasons_no_overlap EXCLUDE USING gist (
  company_id WITH =,
  daterange(start_date, end_date, '[]') WITH &&
);

COMMIT;
