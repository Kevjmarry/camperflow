-- Rollback for migration 104: restores the live state before 104 (checked against the live
-- pg_policies on 2026-12-04). 104 did not change any existing policy; this removes what it added.
--
-- The private bucket checklist-id-documents and the files in it are KEPT on purpose:
-- dropping it would delete ID photos that were already moved. After a rollback of the app
-- code those moved photos no longer show in the checklist screen until they are moved back.

BEGIN;

DROP POLICY IF EXISTS "Staff read own company id documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff upload own company id documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff update own company id documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff delete own company id documents" ON storage.objects;

ALTER TABLE public.company_settings DROP COLUMN IF EXISTS id_photos_secured_at;

COMMIT;
