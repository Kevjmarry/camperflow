-- Rollback 208: package photos. Puts get_widget_request_options back as it was before 208
-- (the two added photo_path keys removed) and drops booking_charges.photo_path.
-- Uploaded package pictures stay in the extra-photos bucket (remove them there if wanted).
BEGIN;

DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.get_widget_request_options(uuid)'::regprocedure);
  v_new := replace(v_def, '''name_i18n'', c.name_i18n, ''photo_path'', c.photo_path,', '''name_i18n'', c.name_i18n,');
  v_new := replace(v_new, 'jsonb_build_object(''name'', x.name, ''name_i18n'', x.name_i18n, ''photo_path'', x.photo_path)',
                          'jsonb_build_object(''name'', x.name, ''name_i18n'', x.name_i18n)');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'Rollback 208: the 208 photo keys were not found';
  END IF;
  EXECUTE v_new;
END
$do$;

REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

ALTER TABLE public.booking_charges DROP CONSTRAINT IF EXISTS booking_charges_photo_path_check;
ALTER TABLE public.booking_charges DROP COLUMN IF EXISTS photo_path;

COMMIT;
