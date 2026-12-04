-- Migration 104: lock down checklist evidence storage (digital booking flow, Phase 0)
--
-- 1. checklist-evidence (vehicle photos, public by link): upload/update/delete only into the
--    caller's own company folder, checked against staff_profiles via current_staff_company_id().
--    Before: any signed-in user whose (self-editable) user_metadata said role=staff could write
--    or delete in every company's folder. Public read stays: the guest portal shows these
--    photos to guests, who have no account (revisit in Phase 4).
-- 2. New private bucket checklist-id-documents for ID document photos (group 'id'): read,
--    upload, update, delete only by staff of the company that owns the folder.
-- 3. company_settings.id_photos_secured_at: set when a company's old ID photos have been
--    moved to the private bucket (done by the app, with an admin's own session).
--
-- Paths in both buckets: {company_id}/{booking_id}_{surname}/{checklist_type}/{group}/{file}.jpg
-- Rollback: supabase/rollback/104_rollback.sql

BEGIN;

-- ── 1. checklist-evidence: write only into the own company's folder ──────────
DROP POLICY IF EXISTS "Staff can upload checklist evidence" ON storage.objects;
DROP POLICY IF EXISTS "Staff can update checklist evidence" ON storage.objects;
DROP POLICY IF EXISTS "Staff can delete checklist evidence" ON storage.objects;

CREATE POLICY "Staff upload own company checklist evidence"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'checklist-evidence'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff update own company checklist evidence"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'checklist-evidence'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  )
  WITH CHECK (
    bucket_id = 'checklist-evidence'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff delete own company checklist evidence"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'checklist-evidence'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

-- ── 2. Private bucket for ID document photos ─────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('checklist-id-documents', 'checklist-id-documents', false, 10485760,
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE POLICY "Staff read own company id documents"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'checklist-id-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff upload own company id documents"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'checklist-id-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff update own company id documents"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'checklist-id-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  )
  WITH CHECK (
    bucket_id = 'checklist-id-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff delete own company id documents"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'checklist-id-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

-- ── 3. Marker: old ID photos moved ───────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS id_photos_secured_at timestamptz;

COMMIT;
