-- Migration 109: tablet signing of rental contracts: evidence and per-company signing mode
-- (digital booking flow, Phase 2 PR C1; see docs/digital-signing-assessment.md)
--
-- 1. company_settings.contract_signing_mode / contract_signing_mode_company: 'tablet' or 'paper',
--    for individual and company renters separately (a company whose own terms still require paper,
--    or that wants paper for B2B, switches it off without code changes).
-- 2. contract_signatures gets the evidence recorded at signing:
--    - method ('tablet' | 'paper_scan')
--    - the consent text the renter ticked, and when
--    - the SHA-256 of the exact PDF shown before signing
--    - the ID check (document type, last 4 characters, the staff member who checked)
--    No pen dynamics are stored: signature image only (no biometric data, GDPR art. 9).
-- 3. contract_events: new event 'viewed' (renter shown the contract); log_contract_event allows it
--    on a draft as well as a signed contract.
-- 4. sign_contract is replaced: the consent, pre-sign hash and ID check are now required, and
--    tablet signing is refused while the company's mode for that renter type is 'paper'.
--
-- Unchanged and already in place (107): signed contracts are locked (trg_contracts_lock);
-- signatures and events are append-only; booking-documents has no UPDATE/DELETE policy, so a stored
-- file can't be overwritten or removed by staff.
--
-- Rollback: supabase/rollback/109_rollback.sql

BEGIN;

-- ── 1. Signing mode per company and renter type ──────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN contract_signing_mode text NOT NULL DEFAULT 'tablet'
    CONSTRAINT company_settings_contract_signing_mode_check CHECK (contract_signing_mode IN ('tablet', 'paper')),
  ADD COLUMN contract_signing_mode_company text NOT NULL DEFAULT 'tablet'
    CONSTRAINT company_settings_contract_signing_mode_company_check CHECK (contract_signing_mode_company IN ('tablet', 'paper'));

-- ── 2. Evidence on each signature ────────────────────────────────────────────
ALTER TABLE public.contract_signatures
  ADD COLUMN method            text NOT NULL DEFAULT 'tablet' CHECK (method IN ('tablet', 'paper_scan')),
  ADD COLUMN consent_text      text CHECK (consent_text IS NULL OR char_length(consent_text) BETWEEN 1 AND 1000),
  ADD COLUMN consent_at        timestamptz,
  ADD COLUMN presign_sha256    text CHECK (presign_sha256 IS NULL OR presign_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN id_document_type  text CHECK (id_document_type IS NULL OR id_document_type IN ('id_card', 'passport', 'driving_licence', 'other')),
  ADD COLUMN id_document_last4 text CHECK (id_document_last4 IS NULL OR id_document_last4 ~ '^[A-Za-z0-9]{1,4}$'),
  ADD COLUMN id_checked_by     uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL;

-- ── 3. 'viewed' event ────────────────────────────────────────────────────────
ALTER TABLE public.contract_events DROP CONSTRAINT contract_events_event_check;
ALTER TABLE public.contract_events
  ADD CONSTRAINT contract_events_event_check CHECK (event IN ('created', 'template_changed', 'signed', 'voided',
                                                              'emailed', 'downloaded', 'printed', 'viewed'));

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
  IF coalesce(p_event, '') NOT IN ('emailed', 'downloaded', 'printed', 'viewed')
     OR (p_detail IS NOT NULL AND (jsonb_typeof(p_detail) <> 'object' OR char_length(p_detail::text) > 2000)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  -- 'viewed' is logged while the renter reads the draft; the others only for a signed contract.
  IF NOT EXISTS (SELECT 1 FROM public.contracts c
                  WHERE c.id = p_contract_id AND c.company_id = v_company
                    AND (c.status = 'signed' OR (p_event = 'viewed' AND c.status = 'draft'))) THEN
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

-- ── 4. sign_contract with the evidence ───────────────────────────────────────
DROP FUNCTION public.sign_contract(uuid, jsonb, text, text, text, text, text, text, text, text);

-- Called once both signatures are drawn and the signed PDF is uploaded (all three files under
-- {company}/{booking}/contracts/{contract}/). Freezes the values and records both signatures with
-- the consent, the hash of the PDF the renter saw, and the ID check.
CREATE FUNCTION public.sign_contract(
  p_contract_id          uuid,
  p_values               jsonb,
  p_guest_name           text,
  p_staff_name           text,
  p_guest_signature_path text,
  p_staff_signature_path text,
  p_pdf_path             text,
  p_pdf_sha256           text,
  p_consent_text         text,
  p_presign_sha256       text,
  p_id_document_type     text,
  p_id_document_last4    text,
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
  v_mode    text;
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

  SELECT c.id, c.booking_id, c.status, c.variant INTO v_c
    FROM public.contracts c WHERE c.id = p_contract_id AND c.company_id = v_company
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_c.status <> 'draft' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_draft');
  END IF;

  SELECT CASE WHEN v_c.variant = 'company' THEN s.contract_signing_mode_company ELSE s.contract_signing_mode END
    INTO v_mode FROM public.company_settings s WHERE s.id = v_company;
  IF coalesce(v_mode, 'tablet') <> 'tablet' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'paper_mode');
  END IF;

  v_prefix := format('%s/%s/contracts/%s/', v_company, v_c.booking_id, v_c.id);
  IF p_values IS NULL OR jsonb_typeof(p_values) <> 'object' OR char_length(p_values::text) > 20000
     OR char_length(btrim(coalesce(p_guest_name, ''))) NOT BETWEEN 1 AND 200
     OR char_length(btrim(coalesce(p_staff_name, ''))) NOT BETWEEN 1 AND 200
     OR coalesce(p_pdf_sha256, '') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_presign_sha256, '') !~ '^[0-9a-f]{64}$'
     OR char_length(btrim(coalesce(p_consent_text, ''))) NOT BETWEEN 1 AND 1000
     OR coalesce(p_id_document_type, '') NOT IN ('id_card', 'passport', 'driving_licence', 'other')
     OR coalesce(p_id_document_last4, '') !~ '^[A-Za-z0-9]{1,4}$'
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

  INSERT INTO public.contract_signatures
    (company_id, contract_id, signer_role, signer_name, staff_profile_id, image_path, ip, user_agent,
     method, consent_text, consent_at, presign_sha256, id_document_type, id_document_last4, id_checked_by)
  VALUES
    (v_company, v_c.id, 'guest', btrim(p_guest_name), NULL, p_guest_signature_path, v_ip, v_ua,
     'tablet', btrim(p_consent_text), now(), p_presign_sha256, p_id_document_type, upper(p_id_document_last4), v_profile),
    (v_company, v_c.id, 'staff', btrim(p_staff_name), v_profile, p_staff_signature_path, v_ip, v_ua,
     'tablet', NULL, NULL, p_presign_sha256, NULL, NULL, NULL);

  INSERT INTO public.contract_events (company_id, contract_id, event, staff_profile_id, ip, user_agent, detail)
  VALUES (v_company, v_c.id, 'signed', v_profile, v_ip, v_ua,
          jsonb_build_object('pdf_sha256', p_pdf_sha256, 'presign_sha256', p_presign_sha256, 'method', 'tablet'));

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.sign_contract(uuid, jsonb, text, text, text, text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sign_contract(uuid, jsonb, text, text, text, text, text, text, text, text, text, text, text, text) TO authenticated;

COMMIT;
