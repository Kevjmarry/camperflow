-- Migration 166: file list for "Export my data" (account data lifecycle, follows 165).
-- Browsing storage folder by folder is far too slow for a whole company (the storage read rules
-- are checked for every file in the bucket on each browse; the demo's booking documents never
-- answered). This returns the caller's own company's file paths in one query instead:
--   * the 7 company buckets: files under "{company_id}/";
--   * vehicle-photos: files under "{vehicle_id}/" of the company's own vehicles.
-- Only an active admin of the company may call it, and only for their own company (no parameter).
-- It lists paths only; the files are still downloaded through the normal storage read rules.
-- Rollback: supabase/rollback/166_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.export_company_files()
RETURNS TABLE (bucket text, path text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company uuid;
BEGIN
  SELECT sp.company_id INTO v_company
    FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid() AND sp.role = 'admin' AND sp.active
   LIMIT 1;
  IF v_company IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;

  RETURN QUERY
    SELECT o.bucket_id::text, o.name::text
      FROM storage.objects o
     WHERE (o.bucket_id IN ('company-logos', 'checklist-evidence', 'checklist-id-documents', 'booking-documents',
                            'legal-documents', 'extra-photos', 'guest-report-photos')
            AND o.name LIKE v_company::text || '/%')
        OR (o.bucket_id = 'vehicle-photos'
            AND split_part(o.name, '/', 1) IN (SELECT v.id::text FROM public.vehicles v WHERE v.company_id = v_company))
     ORDER BY 1, 2;
END;
$$;
REVOKE ALL ON FUNCTION public.export_company_files() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_company_files() TO authenticated;

COMMIT;
