-- Rollback for migration 137: restores the vehicle-photos upload rule as 135 created it.

BEGIN;

DROP POLICY IF EXISTS vehicle_photos_upload ON storage.objects;

CREATE POLICY vehicle_photos_upload
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'vehicle-photos'
    AND EXISTS (
      SELECT 1 FROM public.vehicles v
      WHERE v.id::text = (storage.foldername(name))[1]
        AND v.company_id = public.current_staff_company_id()
    )
  );

COMMIT;
