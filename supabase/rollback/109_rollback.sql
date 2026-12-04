-- Rollback for migration 109: back to 107's sign_contract / log_contract_event, no 'viewed' event,
-- no signing mode and no signature evidence columns. Definitions copied from 107 (the live ones).
-- Note: 'viewed' events are deleted; evidence on contracts signed after 109 is dropped with the columns.

BEGIN;

DROP FUNCTION IF EXISTS public.sign_contract(uuid, jsonb, text, text, text, text, text, text, text, text, text, text, text, text);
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

DELETE FROM public.contract_events WHERE event = 'viewed';
ALTER TABLE public.contract_events DROP CONSTRAINT contract_events_event_check;
ALTER TABLE public.contract_events
  ADD CONSTRAINT contract_events_event_check CHECK (event IN ('created', 'template_changed', 'signed', 'voided',
                                                              'emailed', 'downloaded', 'printed'));

ALTER TABLE public.contract_signatures
  DROP COLUMN method,
  DROP COLUMN consent_text,
  DROP COLUMN consent_at,
  DROP COLUMN presign_sha256,
  DROP COLUMN id_document_type,
  DROP COLUMN id_document_last4,
  DROP COLUMN id_checked_by;

ALTER TABLE public.company_settings
  DROP COLUMN contract_signing_mode,
  DROP COLUMN contract_signing_mode_company;

COMMIT;
