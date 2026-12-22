-- Migration 208: package photos for the booking widget ("What's included?").
-- 1. booking_charges.photo_path: one picture per package (same public extra-photos bucket as
--    extras, under the company's folder; the storage rules from 119 already limit uploads and
--    deletes to managers of that company). NULL = no photo; the widget then shows nothing new.
-- 2. get_widget_request_options: each package carries its photo_path, and 'rule_names' (which
--    also names package-only parts since 201) carries each extra's photo_path, so parts that
--    are not offered on their own (Epic VIP: Projector, Starlink) can show their photo.
--    Paths only: no prices, no stock. Edits the live definition in place and refuses if the
--    expected text is not there exactly once.
-- 3. Fix (same as 205, for charges): deleting several seasons at once failed when a fee or extra
--    listed them (the Alpine demo reset failed again on 2026-12-22 with "season_ids: every season
--    must belong to the same company"). booking_charges_check_seasons now checks only seasons
--    being ADDED; inserts and a changed company_id still check every listed season.
BEGIN;

CREATE OR REPLACE FUNCTION public.booking_charges_check_seasons()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF cardinality(NEW.season_ids) > 0 AND EXISTS (
    SELECT 1 FROM unnest(NEW.season_ids) AS sid
     WHERE (TG_OP = 'INSERT' OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NOT (sid = ANY (OLD.season_ids)))
       AND NOT EXISTS (SELECT 1 FROM public.rate_seasons s WHERE s.id = sid AND s.company_id = NEW.company_id)
  ) THEN
    RAISE EXCEPTION 'season_ids: every season must belong to the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_charges_check_seasons() FROM PUBLIC, anon;

ALTER TABLE public.booking_charges
  ADD COLUMN photo_path text;
ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_photo_path_check
    CHECK (photo_path IS NULL OR (char_length(photo_path) <= 300 AND photo_path LIKE company_id::text || '/%'));

DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.get_widget_request_options(uuid)'::regprocedure);

  IF (length(v_def) - length(replace(v_def, '''name_i18n'', c.name_i18n,', ''))) / length('''name_i18n'', c.name_i18n,') <> 1 THEN
    RAISE EXCEPTION 'Migration 208: the package name line of get_widget_request_options was not found exactly once';
  END IF;
  IF (length(v_def) - length(replace(v_def, 'jsonb_build_object(''name'', x.name, ''name_i18n'', x.name_i18n)', ''))) / length('jsonb_build_object(''name'', x.name, ''name_i18n'', x.name_i18n)') <> 1 THEN
    RAISE EXCEPTION 'Migration 208: the rule_names object of get_widget_request_options was not found exactly once';
  END IF;

  v_new := replace(v_def, '''name_i18n'', c.name_i18n,', '''name_i18n'', c.name_i18n, ''photo_path'', c.photo_path,');
  v_new := replace(v_new, 'jsonb_build_object(''name'', x.name, ''name_i18n'', x.name_i18n)',
                          'jsonb_build_object(''name'', x.name, ''name_i18n'', x.name_i18n, ''photo_path'', x.photo_path)');
  EXECUTE v_new;
END
$do$;

-- Same grants as before (CREATE OR REPLACE keeps them; stated again for clarity).
REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

COMMIT;
