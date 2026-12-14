-- Migration 168: "Your documents" (Epic setup PR 2, queue items 13, 19, 23).
--
-- 1. company_documents + private bucket company-documents: the company's own T&Cs, contract and
--    price list, kept so CamperFlow can read them again (setup step 1, re-check after changes) and
--    reuse a T&C PDF for the guest Terms. Managers of the company only (read, upload, delete);
--    other staff and guests nothing. Path: {company_id}/{uuid}/{file name}. Max 10 MB per file.
-- 2. delete_legal_version(id): a published T&C or contract version that no guest has accepted and
--    no contract uses can be deleted (a mistaken upload). If it was the current one, the version
--    before it becomes current again (published as a new version number; history is kept).
--    Versions guests accepted or signed stay forever as proof (ON DELETE RESTRICT already).
-- 3. retire_legal_version(id): "Stop using these terms / this contract" without a replacement.
--    The immutability trigger (105) already allows setting retired_at once; nothing else changes.
-- 4. export_company_files (166): also lists the company-documents bucket ("Export my data").
--    Account clean-up deletes the bucket's company folder through lib/accounts/companyFiles.ts.
--
-- Same rules as every other company table: scoped by current_staff_company_id(), managers via
-- current_staff_can_manage(); SECURITY DEFINER functions check the caller's company inside and
-- are revoked from PUBLIC and anon. No service-role key.
--
-- Rollback: supabase/rollback/168_rollback.sql

BEGIN;

-- ── 1. company_documents ────────────────────────────────────────────────────
CREATE TABLE public.company_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('terms', 'contract', 'price_list', 'other')),
  locale       text CHECK (locale IS NULL OR locale IN ('en', 'de', 'sk', 'pl', 'cs')),
  file_name    text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 200),
  storage_path text NOT NULL UNIQUE,
  mime_type    text NOT NULL CHECK (char_length(mime_type) <= 200),
  size_bytes   integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_at  timestamptz NOT NULL DEFAULT now(),
  uploaded_by  uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  read_at      timestamptz,
  CHECK (split_part(storage_path, '/', 1) = company_id::text)
);
CREATE INDEX company_documents_company ON public.company_documents (company_id, uploaded_at DESC);

ALTER TABLE public.company_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Managers read own company documents"
  ON public.company_documents FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY "Managers add own company documents"
  ON public.company_documents FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY "Managers update own company documents"
  ON public.company_documents FOR UPDATE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY "Managers delete own company documents"
  ON public.company_documents FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

REVOKE ALL ON public.company_documents FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_documents TO authenticated;

-- Only the "read again" time may change after upload; the file itself never does.
CREATE OR REPLACE FUNCTION public.company_documents_fixed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'read_at' - 'kind' - 'locale') IS DISTINCT FROM (to_jsonb(OLD) - 'read_at' - 'kind' - 'locale') THEN
    RAISE EXCEPTION 'A stored document cannot be changed; upload a new one' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_company_documents_fixed
  BEFORE UPDATE ON public.company_documents
  FOR EACH ROW EXECUTE FUNCTION public.company_documents_fixed();

-- Private bucket: never public, own company folder, managers only.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('company-documents', 'company-documents', false, 10485760, ARRAY[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Managers read own company document files"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'company-documents'
    AND (storage.foldername(name))[1] = (SELECT public.current_staff_company_id())::text
    AND (SELECT public.current_staff_can_manage()));
CREATE POLICY "Managers upload own company document files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'company-documents'
    AND (storage.foldername(name))[1] = (SELECT public.current_staff_company_id())::text
    AND (SELECT public.current_staff_can_manage()));
CREATE POLICY "Managers delete own company document files"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'company-documents'
    AND (storage.foldername(name))[1] = (SELECT public.current_staff_company_id())::text
    AND (SELECT public.current_staff_can_manage()));

-- ── 2. delete_legal_version ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_legal_version(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  d         public.legal_documents;
  prev      public.legal_documents;
  v_version integer;
  v_new     uuid;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO d FROM public.legal_documents WHERE id = p_id AND company_id = v_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;

  -- Same lock as publishing a version of this kind, variant and language (105 / 107).
  IF d.kind = 'terms' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':terms:' || d.locale, 105));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':contract:' || d.variant || ':' || d.locale, 107));
  END IF;

  IF EXISTS (SELECT 1 FROM public.terms_acceptances a WHERE a.legal_document_id = d.id)
     OR EXISTS (SELECT 1 FROM public.contracts c WHERE c.legal_document_id = d.id) THEN
    RAISE EXCEPTION 'in_use' USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.legal_documents WHERE id = d.id;

  -- The deleted one was current: the version before it takes over again.
  IF d.retired_at IS NULL THEN
    SELECT * INTO prev FROM public.legal_documents p
     WHERE p.company_id = v_company AND p.kind = d.kind AND coalesce(p.variant, '') = coalesce(d.variant, '')
       AND p.locale = d.locale
     ORDER BY p.version DESC LIMIT 1;
    IF FOUND THEN
      SELECT coalesce(max(p.version), 0) + 1 INTO v_version FROM public.legal_documents p
       WHERE p.company_id = v_company AND p.kind = d.kind AND coalesce(p.variant, '') = coalesce(d.variant, '')
         AND p.locale = d.locale;
      INSERT INTO public.legal_documents (company_id, kind, variant, locale, version, title, storage_path, template_body, sha256, created_by)
      VALUES (v_company, prev.kind, prev.variant, prev.locale, v_version, prev.title, prev.storage_path, prev.template_body, prev.sha256,
              (SELECT sp.profile_id FROM public.staff_profiles sp WHERE sp.auth_user_id = auth.uid()))
      RETURNING id INTO v_new;
      RETURN jsonb_build_object('deleted', true, 'restored_id', v_new, 'restored_version', v_version);
    END IF;
  END IF;
  RETURN jsonb_build_object('deleted', true, 'restored_id', NULL, 'restored_version', NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.delete_legal_version(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_legal_version(uuid) TO authenticated;

-- ── 3. retire_legal_version ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.retire_legal_version(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  UPDATE public.legal_documents SET retired_at = now()
   WHERE id = p_id AND company_id = v_company AND retired_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('retired', true);
END;
$$;
REVOKE ALL ON FUNCTION public.retire_legal_version(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retire_legal_version(uuid) TO authenticated;

-- ── 4. export_company_files: + company-documents ────────────────────────────
CREATE OR REPLACE FUNCTION public.export_company_files()
RETURNS TABLE (bucket text, path text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company uuid;
BEGIN
  SELECT sp.company_id INTO v_company
    FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid() AND sp.role = 'admin' AND sp.active
   LIMIT 1;
  IF v_company IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;

  RETURN QUERY
    SELECT o.bucket_id::text, o.name::text
      FROM storage.objects o
     WHERE (o.bucket_id IN ('company-logos', 'checklist-evidence', 'checklist-id-documents', 'booking-documents',
                            'legal-documents', 'extra-photos', 'guest-report-photos', 'company-documents')
            AND o.name LIKE v_company::text || '/%')
        OR (o.bucket_id = 'vehicle-photos'
            AND split_part(o.name, '/', 1) IN (SELECT v.id::text FROM public.vehicles v WHERE v.company_id = v_company))
     ORDER BY 1, 2;
END;
$$;
REVOKE ALL ON FUNCTION public.export_company_files() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_company_files() TO authenticated;

COMMIT;
