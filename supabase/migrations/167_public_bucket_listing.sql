-- Migration 167: launch check 2026-12-13 (Supabase security advisor: "public bucket allows listing").
-- Live definitions checked first (pg_policies, 2026-12-13).
--
-- company-logos ("Anyone can view company logos", anon + authenticated) and vehicle-photos
-- ("vehicle_photos_read", public) let anyone, without a login, LIST every company's files.
-- Replaced by: staff read/list their own company's files only (same rule as checklist-evidence
-- in 135). Logos and vehicle photos keep showing everywhere: pages use public links
-- (/object/public/...), which a public bucket serves without any read rule. Staff uploads keep
-- working: they use upsert, which needs a read rule on the staff's own files (kept here).
--
-- Unchanged: the upload/update/delete rules of both buckets.
-- Rollback: supabase/rollback/167_rollback.sql

BEGIN;

DROP POLICY IF EXISTS "Anyone can view company logos" ON storage.objects;
DROP POLICY IF EXISTS "vehicle_photos_read" ON storage.objects;

CREATE POLICY "Staff read own company logos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'company-logos'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff read own vehicle photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'vehicle-photos'
    AND EXISTS (
      SELECT 1 FROM public.vehicles v
      WHERE v.id::text = (storage.foldername(objects.name))[1]
        AND v.company_id = public.current_staff_company_id()
    )
  );

COMMIT;
