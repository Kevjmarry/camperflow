-- Rollback for migration 168. Removes the stored company documents (table, policies, bucket
-- policies), the two legal-version functions, and puts export_company_files back as in 166
-- (the live definition before 168).
-- Files already uploaded to the company-documents bucket are NOT deleted here (Supabase does not
-- allow deleting storage files from SQL): empty the bucket in the dashboard (Storage →
-- company-documents → select all → Delete) before running this, or the bucket line below fails.
-- Versions deleted with delete_legal_version stay deleted; versions restored by it stay.

BEGIN;

DROP FUNCTION IF EXISTS public.delete_legal_version(uuid);
DROP FUNCTION IF EXISTS public.retire_legal_version(uuid);

DROP POLICY IF EXISTS "Managers read own company document files" ON storage.objects;
DROP POLICY IF EXISTS "Managers upload own company document files" ON storage.objects;
DROP POLICY IF EXISTS "Managers delete own company document files" ON storage.objects;
DELETE FROM storage.buckets WHERE id = 'company-documents'
  AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'company-documents');

DROP TABLE IF EXISTS public.company_documents;
DROP FUNCTION IF EXISTS public.company_documents_fixed();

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
