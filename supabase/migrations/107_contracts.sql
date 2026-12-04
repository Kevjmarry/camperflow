-- Migration 107: digital rental contracts (digital booking flow, Phase 2 PR B)
--
-- At handover the guest signs the contract on the staff tablet and staff countersign. Values are
-- filled from the booking, checked by staff and frozen at signing.
--
-- 1. legal_documents (105) also holds contract templates: kind 'contract', variant
--    ('individual' | 'company') and template_body (text with {{merge_fields}}). Versions count
--    per company, kind, variant and language; a published version still never changes.
--    publish_contract_template(variant, locale, title, body): managers, own company only.
-- 2. contracts: one per booking (a voided one can be replaced). status draft → signed, or → void.
--    field_values = the values on the contract, frozen at signing with the PDF and its SHA-256.
--    contract_signatures: guest and staff signature (drawn on the tablet), name, time, browser.
--    contract_events: audit trail (created, template_changed, signed, voided, emailed,
--    downloaded, printed). Staff read their own company's rows; nobody writes directly, only
--    through the functions below; a signed contract can only be voided, a void one never changes.
-- 3. Storage bucket booking-documents (private): staff read their own company's folder and upload
--    into it for their own company's bookings; no update or delete, so a file can never be swapped.
--    Path: {company_id}/{booking_id}/contracts/{contract_id}/{file}
-- 4. Defaults for the contract: company_settings contract_pickup_place / contract_pickup_time /
--    contract_return_time (staff can change them per contract); vehicles has_gps /
--    starlink_data_limit; booking_charges.contract_role ('vip' | 'projector' | 'starlink') marks
--    which extra or package ticks which box on the contract.
-- 5. Staff functions (authenticated, own company, add-on 'digital_contracts' on):
--    start_contract, save_contract_draft, sign_contract, void_contract (managers),
--    log_contract_event.
--
-- Rollback: supabase/rollback/107_rollback.sql

BEGIN;

-- ── 1. legal_documents: contract templates ───────────────────────────────────
ALTER TABLE public.legal_documents
  ADD COLUMN variant       text CHECK (variant IS NULL OR variant IN ('individual', 'company')),
  ADD COLUMN template_body text CHECK (template_body IS NULL OR char_length(template_body) <= 200000),
  ALTER COLUMN storage_path DROP NOT NULL;

ALTER TABLE public.legal_documents DROP CONSTRAINT legal_documents_kind_check;
ALTER TABLE public.legal_documents
  ADD CONSTRAINT legal_documents_kind_check CHECK (kind IN ('terms', 'contract')),
  -- terms: a PDF file, no variant; contracts: a variant and a template text
  ADD CONSTRAINT legal_documents_kind_shape CHECK (
    (kind = 'terms' AND storage_path IS NOT NULL AND variant IS NULL AND template_body IS NULL)
    OR (kind = 'contract' AND variant IS NOT NULL AND template_body IS NOT NULL)
  );

ALTER TABLE public.legal_documents DROP CONSTRAINT legal_documents_company_id_kind_locale_version_key;
CREATE UNIQUE INDEX legal_documents_version_unique
  ON public.legal_documents (company_id, kind, coalesce(variant, ''), locale, version);

DROP INDEX public.legal_documents_one_current;
CREATE UNIQUE INDEX legal_documents_one_current
  ON public.legal_documents (company_id, kind, coalesce(variant, ''), locale) WHERE retired_at IS NULL;

CREATE OR REPLACE FUNCTION public.publish_contract_template(
  p_variant text,
  p_locale  text,
  p_title   text,
  p_body    text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
  v_sha     text;
  v_version integer;
  v_id      uuid;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_variant, '') NOT IN ('individual', 'company')
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR char_length(btrim(coalesce(p_title, ''))) NOT BETWEEN 1 AND 200
     OR char_length(coalesce(p_body, '')) NOT BETWEEN 100 AND 200000
     OR position('{{signature:renter}}' IN p_body) = 0
     OR position('{{signature:staff}}' IN p_body) = 0 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  v_sha := encode(sha256(convert_to(p_body, 'UTF8')), 'hex');
  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':contract:' || p_variant || ':' || p_locale, 107));

  -- Same text as the current version: nothing to publish.
  SELECT d.id, d.version INTO v_id, v_version
    FROM public.legal_documents d
   WHERE d.company_id = v_company AND d.kind = 'contract' AND d.variant = p_variant
     AND d.locale = p_locale AND d.retired_at IS NULL AND d.sha256 = v_sha;
  IF FOUND THEN
    RETURN jsonb_build_object('id', v_id, 'version', v_version, 'unchanged', true);
  END IF;

  SELECT coalesce(max(d.version), 0) + 1 INTO v_version
    FROM public.legal_documents d
   WHERE d.company_id = v_company AND d.kind = 'contract' AND d.variant = p_variant AND d.locale = p_locale;

  UPDATE public.legal_documents
     SET retired_at = now()
   WHERE company_id = v_company AND kind = 'contract' AND variant = p_variant
     AND locale = p_locale AND retired_at IS NULL;

  INSERT INTO public.legal_documents (company_id, kind, variant, locale, version, title, template_body, sha256, created_by)
  VALUES (v_company, 'contract', p_variant, p_locale, v_version, btrim(p_title), p_body, v_sha, v_profile)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id, 'version', v_version, 'unchanged', false);
END;
$$;
REVOKE ALL ON FUNCTION public.publish_contract_template(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_contract_template(text, text, text, text) TO authenticated;

-- ── 2. contracts, signatures, events ─────────────────────────────────────────
CREATE TABLE public.contracts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id        uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  legal_document_id uuid NOT NULL REFERENCES public.legal_documents(id) ON DELETE RESTRICT,
  variant           text NOT NULL CHECK (variant IN ('individual', 'company')),
  locale            text NOT NULL CHECK (locale IN ('en', 'de', 'sk', 'pl', 'cs')),
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'signed', 'void')),
  field_values      jsonb NOT NULL DEFAULT '{}'::jsonb
                    CHECK (jsonb_typeof(field_values) = 'object' AND char_length(field_values::text) <= 20000),
  pdf_path          text,
  pdf_sha256        text CHECK (pdf_sha256 IS NULL OR pdf_sha256 ~ '^[0-9a-f]{64}$'),
  signed_at         timestamptz,
  voided_at         timestamptz,
  voided_by         uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  void_reason       text CHECK (void_reason IS NULL OR char_length(void_reason) <= 500),
  created_by        uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'signed' OR (pdf_path IS NOT NULL AND pdf_sha256 IS NOT NULL AND signed_at IS NOT NULL)),
  CHECK (status <> 'void' OR voided_at IS NOT NULL)
);
-- One open (draft or signed) contract per booking.
CREATE UNIQUE INDEX contracts_one_open ON public.contracts (booking_id) WHERE status <> 'void';
CREATE INDEX contracts_company ON public.contracts (company_id, created_at DESC);

CREATE TABLE public.contract_signatures (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  contract_id    uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  signer_role    text NOT NULL CHECK (signer_role IN ('guest', 'staff')),
  signer_name    text NOT NULL CHECK (char_length(btrim(signer_name)) BETWEEN 1 AND 200),
  staff_profile_id uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  image_path     text NOT NULL,
  ip             text CHECK (ip IS NULL OR char_length(ip) <= 100),
  user_agent     text CHECK (user_agent IS NULL OR char_length(user_agent) <= 500),
  signed_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, signer_role)
);
CREATE INDEX contract_signatures_company ON public.contract_signatures (company_id);

CREATE TABLE public.contract_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  contract_id      uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  event            text NOT NULL CHECK (event IN ('created', 'template_changed', 'signed', 'voided',
                                                  'emailed', 'downloaded', 'printed')),
  staff_profile_id uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  at               timestamptz NOT NULL DEFAULT now(),
  ip               text CHECK (ip IS NULL OR char_length(ip) <= 100),
  user_agent       text CHECK (user_agent IS NULL OR char_length(user_agent) <= 500),
  detail           jsonb CHECK (detail IS NULL OR (jsonb_typeof(detail) = 'object' AND char_length(detail::text) <= 2000))
);
CREATE INDEX contract_events_contract ON public.contract_events (contract_id, at);
CREATE INDEX contract_events_company ON public.contract_events (company_id);

ALTER TABLE public.contracts           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_events     ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff read own company contracts"
  ON public.contracts FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
CREATE POLICY "Staff read own company contract signatures"
  ON public.contract_signatures FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
CREATE POLICY "Staff read own company contract events"
  ON public.contract_events FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- A signed contract can only be voided; a void contract never changes. Signatures and events
-- are never changed (they go away only with their booking).
CREATE OR REPLACE FUNCTION public.contracts_lock()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'void'
     OR (OLD.status = 'signed' AND (
           NEW.status <> 'void'
           OR (to_jsonb(NEW) - ARRAY['status', 'voided_at', 'voided_by', 'void_reason', 'updated_at'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'voided_at', 'voided_by', 'void_reason', 'updated_at']))) THEN
    RAISE EXCEPTION 'A signed or void contract cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_contracts_lock
  BEFORE UPDATE ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION public.contracts_lock();

CREATE OR REPLACE FUNCTION public.contract_records_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Contract signatures and events cannot be changed';
END;
$$;
CREATE TRIGGER trg_contract_signatures_append_only
  BEFORE UPDATE ON public.contract_signatures
  FOR EACH ROW EXECUTE FUNCTION public.contract_records_append_only();
CREATE TRIGGER trg_contract_events_append_only
  BEFORE UPDATE ON public.contract_events
  FOR EACH ROW EXECUTE FUNCTION public.contract_records_append_only();

-- ── 3. Storage: booking-documents (private) ──────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('booking-documents', 'booking-documents', false, 10485760,
        ARRAY['application/pdf', 'image/png', 'image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE POLICY "Staff read own company booking documents"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'booking-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
  );

CREATE POLICY "Staff upload own company booking documents"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'booking-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
    AND EXISTS (SELECT 1 FROM public.bookings b
                 WHERE b.id::text = (storage.foldername(objects.name))[2]
                   AND b.company_id = public.current_staff_company_id())
  );

-- ── 4. Defaults for the contract ─────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN contract_pickup_place text CHECK (contract_pickup_place IS NULL OR char_length(contract_pickup_place) <= 200),
  ADD COLUMN contract_pickup_time  time,
  ADD COLUMN contract_return_time  time;

ALTER TABLE public.vehicles
  ADD COLUMN has_gps             boolean,
  ADD COLUMN starlink_data_limit text CHECK (starlink_data_limit IS NULL OR char_length(starlink_data_limit) <= 100);

ALTER TABLE public.booking_charges
  ADD COLUMN contract_role text CHECK (contract_role IS NULL OR contract_role IN ('vip', 'projector', 'starlink'));
CREATE UNIQUE INDEX booking_charges_one_contract_role
  ON public.booking_charges (company_id, contract_role) WHERE contract_role IS NOT NULL;

-- ── 5a. start_contract ───────────────────────────────────────────────────────
-- Returns the booking's open contract, or creates a draft from the current template. A draft
-- switches to the asked variant/language (new template version) if they differ.
CREATE OR REPLACE FUNCTION public.start_contract(p_booking_id uuid, p_variant text, p_locale text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company  uuid := public.current_staff_company_id();
  v_profile  uuid;
  v_booking  record;
  v_template uuid;
  v_new      uuid;
  v_c        record;
BEGIN
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT public.company_has_addon(v_company, 'digital_contracts') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  IF coalesce(p_variant, '') NOT IN ('individual', 'company')
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT b.id, b.status::text AS status INTO v_booking
    FROM public.bookings b WHERE b.id = p_booking_id AND b.company_id = v_company;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_booking_id::text || ':contract', 107));

  SELECT c.id, c.status, c.variant, c.locale INTO v_c
    FROM public.contracts c WHERE c.booking_id = p_booking_id AND c.status <> 'void';
  IF FOUND AND (v_c.status = 'signed' OR (v_c.variant = p_variant AND v_c.locale = p_locale)) THEN
    RETURN jsonb_build_object('ok', true, 'contract_id', v_c.id, 'status', v_c.status);
  END IF;
  IF v_booking.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cancelled');
  END IF;

  SELECT d.id INTO v_template
    FROM public.legal_documents d
   WHERE d.company_id = v_company AND d.kind = 'contract' AND d.variant = p_variant
     AND d.locale = p_locale AND d.retired_at IS NULL;
  IF v_template IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_template');
  END IF;

  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  IF v_c.id IS NOT NULL THEN
    UPDATE public.contracts
       SET legal_document_id = v_template, variant = p_variant, locale = p_locale, updated_at = now()
     WHERE id = v_c.id;
    INSERT INTO public.contract_events (company_id, contract_id, event, staff_profile_id, detail)
    VALUES (v_company, v_c.id, 'template_changed', v_profile,
            jsonb_build_object('legal_document_id', v_template, 'variant', p_variant, 'locale', p_locale));
    RETURN jsonb_build_object('ok', true, 'contract_id', v_c.id, 'status', 'draft');
  END IF;

  INSERT INTO public.contracts (company_id, booking_id, legal_document_id, variant, locale, created_by)
  VALUES (v_company, p_booking_id, v_template, p_variant, p_locale, v_profile)
  RETURNING id INTO v_new;
  INSERT INTO public.contract_events (company_id, contract_id, event, staff_profile_id, detail)
  VALUES (v_company, v_new, 'created', v_profile, jsonb_build_object('legal_document_id', v_template));
  RETURN jsonb_build_object('ok', true, 'contract_id', v_new, 'status', 'draft');
END;
$$;
REVOKE ALL ON FUNCTION public.start_contract(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_contract(uuid, text, text) TO authenticated;

-- ── 5b. save_contract_draft ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.save_contract_draft(p_contract_id uuid, p_values jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
BEGIN
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_values IS NULL OR jsonb_typeof(p_values) <> 'object' OR char_length(p_values::text) > 20000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  UPDATE public.contracts
     SET field_values = p_values, updated_at = now()
   WHERE id = p_contract_id AND company_id = v_company AND status = 'draft';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_draft');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.save_contract_draft(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_contract_draft(uuid, jsonb) TO authenticated;

-- ── 5c. sign_contract ────────────────────────────────────────────────────────
-- Called once both signatures are drawn and the signed PDF is uploaded (all three files under
-- {company}/{booking}/contracts/{contract}/). Freezes the values and records both signatures.
CREATE OR REPLACE FUNCTION public.sign_contract(
  p_contract_id          uuid,
  p_values               jsonb,
  p_guest_name           text,
  p_staff_name           text,
  p_guest_signature_path text,
  p_staff_signature_path text,
  p_pdf_path             text,
  p_pdf_sha256           text,
  p_ip                   text DEFAULT NULL,
  p_user_agent           text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
  v_c       record;
  v_prefix  text;
  v_ip      text := left(nullif(btrim(coalesce(p_ip, '')), ''), 100);
  v_ua      text := left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500);
BEGIN
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT public.company_has_addon(v_company, 'digital_contracts') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;

  SELECT c.id, c.booking_id, c.status INTO v_c
    FROM public.contracts c WHERE c.id = p_contract_id AND c.company_id = v_company
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_c.status <> 'draft' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_draft');
  END IF;

  v_prefix := format('%s/%s/contracts/%s/', v_company, v_c.booking_id, v_c.id);
  IF p_values IS NULL OR jsonb_typeof(p_values) <> 'object' OR char_length(p_values::text) > 20000
     OR char_length(btrim(coalesce(p_guest_name, ''))) NOT BETWEEN 1 AND 200
     OR char_length(btrim(coalesce(p_staff_name, ''))) NOT BETWEEN 1 AND 200
     OR coalesce(p_pdf_sha256, '') !~ '^[0-9a-f]{64}$'
     OR left(coalesce(p_guest_signature_path, ''), char_length(v_prefix)) <> v_prefix
     OR left(coalesce(p_staff_signature_path, ''), char_length(v_prefix)) <> v_prefix
     OR left(coalesce(p_pdf_path, ''), char_length(v_prefix)) <> v_prefix
     OR p_guest_signature_path = p_staff_signature_path THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF (SELECT count(*) FROM storage.objects o
       WHERE o.bucket_id = 'booking-documents'
         AND o.name IN (p_guest_signature_path, p_staff_signature_path, p_pdf_path)) <> 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'file_missing');
  END IF;

  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  UPDATE public.contracts
     SET status = 'signed', field_values = p_values, pdf_path = p_pdf_path, pdf_sha256 = p_pdf_sha256,
         signed_at = now(), updated_at = now()
   WHERE id = v_c.id;

  INSERT INTO public.contract_signatures (company_id, contract_id, signer_role, signer_name, staff_profile_id, image_path, ip, user_agent)
  VALUES (v_company, v_c.id, 'guest', btrim(p_guest_name), NULL, p_guest_signature_path, v_ip, v_ua),
         (v_company, v_c.id, 'staff', btrim(p_staff_name), v_profile, p_staff_signature_path, v_ip, v_ua);

  INSERT INTO public.contract_events (company_id, contract_id, event, staff_profile_id, ip, user_agent, detail)
  VALUES (v_company, v_c.id, 'signed', v_profile, v_ip, v_ua, jsonb_build_object('pdf_sha256', p_pdf_sha256));

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.sign_contract(uuid, jsonb, text, text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sign_contract(uuid, jsonb, text, text, text, text, text, text, text, text) TO authenticated;

-- ── 5d. void_contract (managers) ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.void_contract(p_contract_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 1 AND 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  UPDATE public.contracts
     SET status = 'void', voided_at = now(), voided_by = v_profile, void_reason = btrim(p_reason), updated_at = now()
   WHERE id = p_contract_id AND company_id = v_company AND status <> 'void';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  INSERT INTO public.contract_events (company_id, contract_id, event, staff_profile_id, detail)
  VALUES (v_company, p_contract_id, 'voided', v_profile, jsonb_build_object('reason', btrim(p_reason)));
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.void_contract(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_contract(uuid, text) TO authenticated;

-- ── 5e. log_contract_event ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.log_contract_event(p_contract_id uuid, p_event text, p_detail jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
BEGIN
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_event, '') NOT IN ('emailed', 'downloaded', 'printed')
     OR (p_detail IS NOT NULL AND (jsonb_typeof(p_detail) <> 'object' OR char_length(p_detail::text) > 2000)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contracts c
                  WHERE c.id = p_contract_id AND c.company_id = v_company AND c.status = 'signed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();
  INSERT INTO public.contract_events (company_id, contract_id, event, staff_profile_id, detail)
  VALUES (v_company, p_contract_id, p_event, v_profile, p_detail);
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.log_contract_event(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_contract_event(uuid, text, jsonb) TO authenticated;

COMMIT;
