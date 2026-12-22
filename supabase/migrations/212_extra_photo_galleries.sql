-- Migration 212: photo galleries for extras and packages in the booking widget.
-- 1. extras.gallery and booking_charges.gallery: up to 8 more photos per extra or package, each
--    {path, caption_i18n}. The existing photo_path stays the cover photo. Paths live in the
--    public extra-photos bucket under the company's folder (the storage rules from 119 already
--    limit uploads and deletes to managers of that company). Captions: sk/en/cs/pl/de, at most
--    120 characters each. '[]' = no gallery; the widget then looks the same as before.
-- 2. get_widget_request_options: each extra and each package also carries its gallery
--    (paths and captions only: no prices, no stock). Edits the live definition (119/201/208)
--    in place and refuses if the expected text is not there exactly once.
BEGIN;

-- The shape rule, shared by both tables. Not SECURITY DEFINER: reads only its arguments.
CREATE OR REPLACE FUNCTION public.photo_gallery_ok(p_gallery jsonb, p_company uuid)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT jsonb_typeof(p_gallery) = 'array'
     AND jsonb_array_length(p_gallery) <= 8
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_gallery) AS e
        WHERE jsonb_typeof(e) <> 'object'
           OR jsonb_typeof(e -> 'path') IS DISTINCT FROM 'string'
           OR char_length(e ->> 'path') > 300
           OR NOT ((e ->> 'path') LIKE p_company::text || '/%')
           OR (e ? 'caption_i18n' AND jsonb_typeof(e -> 'caption_i18n') NOT IN ('object', 'null'))
           OR (jsonb_typeof(e -> 'caption_i18n') = 'object' AND EXISTS (
                 SELECT 1 FROM jsonb_each(e -> 'caption_i18n') AS c
                  WHERE c.key NOT IN ('sk', 'en', 'cs', 'pl', 'de')
                     OR jsonb_typeof(c.value) NOT IN ('string', 'null')
                     OR char_length(c.value #>> '{}') > 120)));
$$;

ALTER TABLE public.extras
  ADD COLUMN gallery jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.extras
  ADD CONSTRAINT extras_gallery_check CHECK (public.photo_gallery_ok(gallery, company_id));

ALTER TABLE public.booking_charges
  ADD COLUMN gallery jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_gallery_check CHECK (public.photo_gallery_ok(gallery, company_id));

DO $do$
DECLARE
  v_def text; v_new text;
  v_extra   constant text := '''photo_path'', cat.photo_path,';
  v_package constant text := '''name_i18n'', c.name_i18n, ''photo_path'', c.photo_path,';
BEGIN
  v_def := pg_get_functiondef('public.get_widget_request_options(uuid)'::regprocedure);

  IF (length(v_def) - length(replace(v_def, v_extra, ''))) / length(v_extra) <> 1 THEN
    RAISE EXCEPTION 'Migration 212: the extra photo line of get_widget_request_options was not found exactly once';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_package, ''))) / length(v_package) <> 1 THEN
    RAISE EXCEPTION 'Migration 212: the package photo line of get_widget_request_options was not found exactly once';
  END IF;

  v_new := replace(v_def, v_extra, v_extra || ' ''gallery'', cat.gallery,');
  v_new := replace(v_new, v_package, v_package || ' ''gallery'', c.gallery,');
  EXECUTE v_new;
END
$do$;

-- Same grants as before (CREATE OR REPLACE keeps them; stated again for clarity).
REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

COMMIT;
