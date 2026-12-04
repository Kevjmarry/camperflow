-- Rollback for migration 104: restores the live storage policies from before 104
-- (as created by migration 022 and confirmed against the live pg_policies before applying).
--
-- The private bucket checklist-id-documents and the files in it are KEPT on purpose:
-- dropping it would delete ID photos that were already moved. After a rollback of the app
-- code those moved photos no longer show in the checklist screen until they are moved back.

BEGIN;

DROP POLICY IF EXISTS "Staff upload own company checklist evidence" ON storage.objects;
DROP POLICY IF EXISTS "Staff update own company checklist evidence" ON storage.objects;
DROP POLICY IF EXISTS "Staff delete own company checklist evidence" ON storage.objects;

CREATE POLICY "Staff can upload checklist evidence"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'checklist-evidence' AND
    (auth.jwt() -> 'user_metadata' ->> 'role') = 'staff'
  );

CREATE POLICY "Staff can update checklist evidence"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'checklist-evidence' AND
    (auth.jwt() -> 'user_metadata' ->> 'role') = 'staff'
  );

CREATE POLICY "Staff can delete checklist evidence"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'checklist-evidence' AND
    (auth.jwt() -> 'user_metadata' ->> 'role') = 'staff'
  );

DROP POLICY IF EXISTS "Staff read own company id documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff upload own company id documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff update own company id documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff delete own company id documents" ON storage.objects;

ALTER TABLE public.company_settings DROP COLUMN IF EXISTS id_photos_secured_at;

COMMIT;
