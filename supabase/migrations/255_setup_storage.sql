-- 255: set-up tick, step 4 (Kevin 2027-01-02): the stored files of the set-up pages.
-- 253/254 closed the tables and functions; the upload rules of the file storage still asked only
-- for "manager" (or, for the company logo, any staff member). Each policy is the live text
-- (pg_policies, 2027-01-02) with set-up rights added:
--   * legal-documents: upload (the terms PDF before it is published).
--   * company-documents: upload and delete. Reading stays manager-level (the Vehicles page reads
--     the van list from them).
--   * extra-photos: upload and delete (Pricing).
--   * company-logos: upload, replace and delete were open to every staff member; now set-up rights.
-- Reading rules, offer images, booking documents and checklist files are not changed.
-- Rollback: supabase/rollback/255_rollback.sql

BEGIN;

DROP POLICY IF EXISTS "Managers upload own company legal documents" ON storage.objects;
CREATE POLICY "Managers upload own company legal documents"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'legal-documents'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_setup()));

DROP POLICY IF EXISTS "Managers upload own company document files" ON storage.objects;
CREATE POLICY "Managers upload own company document files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'company-documents'::text) AND ((storage.foldername(name))[1] = (( SELECT public.current_staff_company_id() AS current_staff_company_id))::text) AND ( SELECT public.current_staff_can_setup() AS current_staff_can_setup)));

DROP POLICY IF EXISTS "Managers delete own company document files" ON storage.objects;
CREATE POLICY "Managers delete own company document files"
  ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'company-documents'::text) AND ((storage.foldername(name))[1] = (( SELECT public.current_staff_company_id() AS current_staff_company_id))::text) AND ( SELECT public.current_staff_can_setup() AS current_staff_can_setup)));

DROP POLICY IF EXISTS "Managers upload own company extra photos" ON storage.objects;
CREATE POLICY "Managers upload own company extra photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'extra-photos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_setup()));

DROP POLICY IF EXISTS "Managers delete own company extra photos" ON storage.objects;
CREATE POLICY "Managers delete own company extra photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'extra-photos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_setup()));

DROP POLICY IF EXISTS "Staff upload own company logos" ON storage.objects;
CREATE POLICY "Staff upload own company logos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_setup()));

DROP POLICY IF EXISTS "Staff update own company logos" ON storage.objects;
CREATE POLICY "Staff update own company logos"
  ON storage.objects FOR UPDATE TO authenticated
  USING (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_setup()))
  WITH CHECK (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_setup()));

DROP POLICY IF EXISTS "Staff delete own company logos" ON storage.objects;
CREATE POLICY "Staff delete own company logos"
  ON storage.objects FOR DELETE TO authenticated
  USING (((bucket_id = 'company-logos'::text) AND ((storage.foldername(name))[1] = (public.current_staff_company_id())::text) AND public.current_staff_can_setup()));

COMMIT;
