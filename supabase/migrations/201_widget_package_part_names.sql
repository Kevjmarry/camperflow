-- Migration 201: the booking widget names package-only parts.
-- get_widget_request_options returned names only for extras guests can book on their own
-- (plus extras named in rules), so a package part that is not offered on its own (Epic VIP:
-- Projector, Starlink) showed as a blank choice, was missing from "Includes:" and from the
-- price summary. 'rule_names' now also carries the active extras that are parts of an active
-- package of the company. Names only: no prices, no stock. Edits the live definition (119)
-- in place and refuses if the expected text is not there.
BEGIN;

DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.get_widget_request_options(uuid)'::regprocedure);
  v_new := replace(v_def,
    'AND  x.id IN (SELECT unnest(cat.requires || cat.excludes) FROM catalog cat)), ''{}''::jsonb)',
    'AND  (x.id IN (SELECT unnest(cat.requires || cat.excludes) FROM catalog cat)
               -- 201: + the parts of the company''s active packages (package-only extras included)
               OR x.id IN (SELECT i.catalog_extra_id FROM public.booking_package_items i
                           JOIN public.booking_charges pc ON pc.id = i.package_id AND pc.company_id = i.company_id
                           WHERE i.company_id = cs.id AND pc.kind = ''package'' AND pc.active))), ''{}''::jsonb)');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'Migration 201: the rule_names filter of get_widget_request_options was not found';
  END IF;
  EXECUTE v_new;
END
$do$;

-- Same grants as before (CREATE OR REPLACE keeps them; stated again for clarity).
REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

COMMIT;
