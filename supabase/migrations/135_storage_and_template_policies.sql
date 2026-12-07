-- Migration 135: security audit 2026-12-06. Closes four rules that trusted data a user can edit
-- or let anyone list files. Live definitions checked first (pg_policies, 2026-12-06).
--
-- 1. checklist-evidence: "Anyone can view checklist evidence" let anyone (no login) LIST every
--    company's damage photos (paths carry guest surnames). Replaced by: staff read/list their own
--    company's folder. Guest pages keep working: they use public links (/object/public/...),
--    which a public bucket serves without this rule.
-- 2. company-logos: upload/update/delete only checked user_metadata.role = 'staff' (anyone can
--    set that on their own account). Now: own company's folder ({company_id}/...).
-- 3. vehicle-photos: any logged-in user could upload. Now: only into a folder named after one of
--    the company's own vehicles ({vehicle_id}/...).
-- 4. checklist_templates / checklist_template_items: "read ... by company" fell back to
--    user_metadata.company_id. Dropped: checklist_templates_select / checklist_template_items_select
--    (staff_profiles based) already give staff the same access.
--
-- Unchanged: public read of company logos and vehicle photos (shown on public pages), the
-- checklist-evidence write rules (app_metadata, set by the server only), guest template read.
-- Rollback: supabase/rollback/135_rollback.sql

BEGIN;

-- ── 1. Checklist evidence: no more anonymous listing ─────────────────────────
DROP POLICY IF EXISTS "Anyone can view checklist evidence" ON storage.objects;

CREATE POLICY "Staff read own company checklist evidence"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'checklist-evidence'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

-- ── 2. Company logos: own company's folder only ──────────────────────────────
DROP POLICY IF EXISTS "Staff can upload company logos" ON storage.objects;
DROP POLICY IF EXISTS "Staff can update company logos" ON storage.objects;
DROP POLICY IF EXISTS "Staff can delete company logos" ON storage.objects;

CREATE POLICY "Staff upload own company logos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'company-logos'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff update own company logos"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'company-logos'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  )
  WITH CHECK (
    bucket_id = 'company-logos'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff delete own company logos"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'company-logos'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

-- ── 3. Vehicle photos: only into the company's own vehicle folders ───────────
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

-- ── 4. Checklist templates: no user_metadata fallback ────────────────────────
DROP POLICY IF EXISTS "read checklist templates by company" ON public.checklist_templates;
DROP POLICY IF EXISTS "read checklist template items by company" ON public.checklist_template_items;

COMMIT;
