-- Migration 137: fixes the vehicle-photos upload rule from 135.
-- In 135 the folder check sat inside "EXISTS (SELECT 1 FROM public.vehicles v ...)", where the
-- unqualified "name" resolved to vehicles.name instead of the file path (storage.objects.name),
-- so staff could no longer upload photos into their own vehicle folders (caught by
-- security-audit.spec.ts). The file path is now qualified as objects.name.
-- Rollback: supabase/rollback/137_rollback.sql (restores the 135 version).

BEGIN;

DROP POLICY IF EXISTS vehicle_photos_upload ON storage.objects;

CREATE POLICY vehicle_photos_upload
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'vehicle-photos'
    AND EXISTS (
      SELECT 1 FROM public.vehicles v
      WHERE v.id::text = (storage.foldername(objects.name))[1]
        AND v.company_id = public.current_staff_company_id()
    )
  );

COMMIT;
