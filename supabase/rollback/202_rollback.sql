-- Rollback for migration 202: no season condition on charges. Removes season_ids from the two
-- live price lists (in place), drops the triggers, their functions and the column.
BEGIN;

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
    SELECT count(*) INTO n FROM regexp_matches(def, ',\s*''season_ids'',\s*to_jsonb\(c\.season_ids\)\)', 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION 'Rollback 202, %: expected exactly one season_ids match, found %', item.fn, n;
    END IF;
    EXECUTE regexp_replace(def, ',\s*''season_ids'',\s*to_jsonb\(c\.season_ids\)\)', ')');
  END LOOP;
END
$$;

DROP TRIGGER IF EXISTS rate_seasons_forget_in_charges ON public.rate_seasons;
DROP FUNCTION IF EXISTS public.rate_seasons_forget_in_charges();
DROP TRIGGER IF EXISTS booking_charges_check_seasons ON public.booking_charges;
DROP FUNCTION IF EXISTS public.booking_charges_check_seasons();
ALTER TABLE public.booking_charges DROP COLUMN IF EXISTS season_ids;

COMMIT;
