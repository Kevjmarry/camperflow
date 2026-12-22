-- Rollback for migration 212: the widget options lose the galleries again (back to the live
-- 208 definition), and the gallery columns, checks and the shape function are dropped.
-- Gallery photos stay in the extra-photos bucket (nothing points to them any more).
BEGIN;

DO $do$
DECLARE
  v_def text; v_new text;
  v_extra   constant text := '''photo_path'', cat.photo_path, ''gallery'', cat.gallery,';
  v_package constant text := '''name_i18n'', c.name_i18n, ''photo_path'', c.photo_path, ''gallery'', c.gallery,';
BEGIN
  v_def := pg_get_functiondef('public.get_widget_request_options(uuid)'::regprocedure);
  v_new := replace(v_def, v_extra, '''photo_path'', cat.photo_path,');
  v_new := replace(v_new, v_package, '''name_i18n'', c.name_i18n, ''photo_path'', c.photo_path,');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'Rollback 212: the gallery lines of get_widget_request_options were not found';
  END IF;
  EXECUTE v_new;
END
$do$;

REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

ALTER TABLE public.extras DROP CONSTRAINT IF EXISTS extras_gallery_check;
ALTER TABLE public.extras DROP COLUMN IF EXISTS gallery;
ALTER TABLE public.booking_charges DROP CONSTRAINT IF EXISTS booking_charges_gallery_check;
ALTER TABLE public.booking_charges DROP COLUMN IF EXISTS gallery;
DROP FUNCTION IF EXISTS public.photo_gallery_ok(jsonb, uuid);

COMMIT;
