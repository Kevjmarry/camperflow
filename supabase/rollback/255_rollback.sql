-- Rollback of 255: the live storage policies of 2027-01-02 (pg_policies), unchanged.

BEGIN;

DROP POLICY IF EXISTS "Managers upload own company legal documents" ON storage.objects;
CREATE POLICY "Managers upload own company legal documents"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'legal-documents'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_manage()));

DROP POLICY IF EXISTS "Managers upload own company document files" ON storage.objects;
CREATE POLICY "Managers upload own company document files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'company-documents'::text) AND ((storage.foldername(name))[1] = (( SELECT public.current_staff_company_id() AS current_staff_company_id))::text) AND ( SELECT public.current_staff_can_manage() AS current_staff_can_manage)));

DROP POLICY IF EXISTS "Managers delete own company document files" ON storage.objects;
CREATE POLICY "Managers delete own company document files"
  ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'company-documents'::text) AND ((storage.foldername(name))[1] = (( SELECT public.current_staff_company_id() AS current_staff_company_id))::text) AND ( SELECT public.current_staff_can_manage() AS current_staff_can_manage)));

DROP POLICY IF EXISTS "Managers upload own company extra photos" ON storage.objects;
CREATE POLICY "Managers upload own company extra photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'extra-photos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_manage()));

DROP POLICY IF EXISTS "Managers delete own company extra photos" ON storage.objects;
CREATE POLICY "Managers delete own company extra photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'extra-photos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_manage()));

DROP POLICY IF EXISTS "Staff upload own company logos" ON storage.objects;
CREATE POLICY "Staff upload own company logos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text)));

DROP POLICY IF EXISTS "Staff update own company logos" ON storage.objects;
CREATE POLICY "Staff update own company logos"
  ON storage.objects FOR UPDATE TO authenticated
  USING (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text)))
  WITH CHECK (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text)));

DROP POLICY IF EXISTS "Staff delete own company logos" ON storage.objects;
CREATE POLICY "Staff delete own company logos"
  ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text)));

COMMIT;
