-- Migration 104: lock down checklist evidence storage (digital booking flow, Phase 0)
--
-- Live check before writing this (pg_policies, 2026-12-04): checklist-evidence write policies
-- are already company-scoped ("Company users can upload/update/delete checklist evidence",
-- split_part(name,'/',1) = app_metadata.company_id). They are NOT changed here. Public read
-- stays: the guest portal shows vehicle photos to guests, who have no account (revisit in Phase 4).
--
-- 1. New private bucket checklist-id-documents for ID document photos (group 'id'): read,
--    upload, update, delete only by staff of the company that owns the folder.
-- 2. company_settings.id_photos_secured_at: set when a company's old ID photos have been
--    moved to the private bucket (done by the app, with an admin's own session).
--
-- Paths in both buckets: {company_id}/{booking_id}_{surname}/{checklist_type}/{group}/{file}.jpg
-- Rollback: supabase/rollback/104_rollback.sql

BEGIN;

-- ── 1. Private bucket for ID document photos ─────────────────────────────────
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

-- ── 2. Marker: old ID photos moved ───────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS id_photos_secured_at timestamptz;

COMMIT;
