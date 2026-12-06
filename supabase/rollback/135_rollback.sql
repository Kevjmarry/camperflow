-- Rollback for migration 135: restores the live definitions recorded on 2026-12-06 (pg_policies).
-- Note: this re-opens the holes 135 closed (anonymous listing of checklist evidence, logo and
-- vehicle-photo writes by any logged-in user, user_metadata company fallback on templates).

BEGIN;

-- 1. Checklist evidence
DROP POLICY IF EXISTS "Staff read own company checklist evidence" ON storage.objects;
CREATE POLICY "Anyone can view checklist evidence"
  ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'checklist-evidence'::text);

-- 2. Company logos
DROP POLICY IF EXISTS "Staff upload own company logos" ON storage.objects;
DROP POLICY IF EXISTS "Staff update own company logos" ON storage.objects;
DROP POLICY IF EXISTS "Staff delete own company logos" ON storage.objects;
CREATE POLICY "Staff can upload company logos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'company-logos'::text) AND (((auth.jwt() -> 'user_metadata'::text) ->> 'role'::text) = 'staff'::text));
CREATE POLICY "Staff can update company logos"
  ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'company-logos'::text) AND (((auth.jwt() -> 'user_metadata'::text) ->> 'role'::text) = 'staff'::text));
CREATE POLICY "Staff can delete company logos"
  ON storage.objects FOR DELETE TO authenticated
  USING ((bucket_id = 'company-logos'::text) AND (((auth.jwt() -> 'user_metadata'::text) ->> 'role'::text) = 'staff'::text));

-- 3. Vehicle photos
DROP POLICY IF EXISTS vehicle_photos_upload ON storage.objects;
CREATE POLICY vehicle_photos_upload
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'vehicle-photos'::text);

-- 4. Checklist templates
CREATE POLICY "read checklist templates by company"
  ON public.checklist_templates FOR SELECT TO authenticated
  USING (company_id = COALESCE((((auth.jwt() -> 'app_metadata'::text) ->> 'company_id'::text))::uuid, (((auth.jwt() -> 'user_metadata'::text) ->> 'company_id'::text))::uuid, ((auth.jwt() ->> 'company_id'::text))::uuid));
CREATE POLICY "read checklist template items by company"
  ON public.checklist_template_items FOR SELECT TO authenticated
  USING (EXISTS ( SELECT 1
   FROM checklist_templates t
  WHERE ((t.id = checklist_template_items.template_id) AND (t.company_id = COALESCE((((auth.jwt() -> 'app_metadata'::text) ->> 'company_id'::text))::uuid, (((auth.jwt() -> 'user_metadata'::text) ->> 'company_id'::text))::uuid, ((auth.jwt() ->> 'company_id'::text))::uuid)))));

COMMIT;
