-- Rollback for migration 201: the widget's rule_names go back to extras named in rules only.
-- Edits the live definition of get_widget_request_options.
BEGIN;

DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.get_widget_request_options(uuid)'::regprocedure);
  v_new := replace(v_def,
    'AND  (x.id IN (SELECT unnest(cat.requires || cat.excludes) FROM catalog cat)
               -- 201: + the parts of the company''s active packages (package-only extras included)
               OR x.id IN (SELECT i.catalog_extra_id FROM public.booking_package_items i
                           JOIN public.booking_charges pc ON pc.id = i.package_id AND pc.company_id = i.company_id
                           WHERE i.company_id = cs.id AND pc.kind = ''package'' AND pc.active))), ''{}''::jsonb)',
    'AND  x.id IN (SELECT unnest(cat.requires || cat.excludes) FROM catalog cat)), ''{}''::jsonb)');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'Rollback 201: the 201 package-part filter was not found';
  END IF;
  EXECUTE v_new;
END
$do$;

COMMIT;
