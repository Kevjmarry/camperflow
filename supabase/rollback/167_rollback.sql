-- Rollback 167: restores the live read rules as they were on 2026-12-13 (pg_policies).

BEGIN;

DROP POLICY IF EXISTS "Staff read own company logos" ON storage.objects;
DROP POLICY IF EXISTS "Staff read own vehicle photos" ON storage.objects;

CREATE POLICY "Anyone can view company logos"
  ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'company-logos');

CREATE POLICY "vehicle_photos_read"
  ON storage.objects FOR SELECT TO public
  USING (bucket_id = 'vehicle-photos');

COMMIT;
