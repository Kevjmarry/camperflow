-- Migration 118: paper signing of rental contracts (digital contracts PR C3)
--
-- The paper contract is the digital one printed: the same PDF (same values, same hash) with empty
-- signature lines. Renter and staff sign it by hand, staff photograph the signed pages and upload
-- them; the contract is then "signed (paper)".
--
-- 1. contract_paper_scans: the photographed or scanned signed pages (1–10 per contract), stored in
--    the private booking-documents bucket under {company}/{booking}/contracts/{contract}/.
--    Staff of the company can read them; rows are added only by sign_contract_paper and never change.
-- 2. log_contract_event: 'printed' is also allowed on a draft (printing for paper signing records
--    the hash of the printed PDF).
-- 3. sign_contract_paper(): signs a draft from the uploaded pages. The stored PDF must be the one
--    printed last (its hash equals the latest 'printed' event's hash), so what was signed on paper
--    is exactly what is stored. Allowed in both signing modes (paper is the fallback when the
--    tablet can't be used). Checks the company, the digital_contracts add-on and that every file
--    exists in storage.
--
-- Unchanged (107/109): signed contracts can only be voided (void_contract, managers, with a
-- reason); a voided contract lets a new one be started and signed.
--
-- Rollback: supabase/rollback/118_rollback.sql

BEGIN;

-- ── 1. Signed pages ──────────────────────────────────────────────────────────
CREATE TABLE public.contract_paper_scans (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  page_no     smallint NOT NULL CHECK (page_no BETWEEN 1 AND 10),
  path        text NOT NULL CHECK (char_length(path) BETWEEN 1 AND 500),
  uploaded_by uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, page_no)
);
CREATE INDEX contract_paper_scans_company ON public.contract_paper_scans (company_id);

ALTER TABLE public.contract_paper_scans ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Staff read own company contract paper scans"
  ON public.contract_paper_scans FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE TRIGGER trg_contract_paper_scans_append_only
  BEFORE UPDATE ON public.contract_paper_scans
  FOR EACH ROW EXECUTE FUNCTION public.contract_records_append_only();

-- ── 2. 'printed' on a draft ──────────────────────────────────────────────────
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
  -- 'viewed' (renter reads the draft) and 'printed' (printed for paper signing) are also logged on
  -- a draft; 'emailed' and 'downloaded' only for a signed contract.
  IF NOT EXISTS (SELECT 1 FROM public.contracts c
                  WHERE c.id = p_contract_id AND c.company_id = v_company
                    AND (c.status = 'signed' OR (p_event IN ('viewed', 'printed') AND c.status = 'draft'))) THEN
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

-- ── 3. sign_contract_paper ───────────────────────────────────────────────────
-- Called once the signed pages and the printed PDF are uploaded. The values were saved on the
-- draft when it was printed and are kept as they are.
CREATE FUNCTION public.sign_contract_paper(
  p_contract_id uuid,
  p_guest_name  text,
  p_staff_name  text,
  p_pdf_path    text,
  p_pdf_sha256  text,
  p_scan_paths  text[],
  p_ip          text DEFAULT NULL,
  p_user_agent  text DEFAULT NULL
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
  v_printed text;
  v_n       int := coalesce(cardinality(p_scan_paths), 0);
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
  IF char_length(btrim(coalesce(p_guest_name, ''))) NOT BETWEEN 1 AND 200
     OR char_length(btrim(coalesce(p_staff_name, ''))) NOT BETWEEN 1 AND 200
     OR coalesce(p_pdf_sha256, '') !~ '^[0-9a-f]{64}$'
     OR left(coalesce(p_pdf_path, ''), char_length(v_prefix)) <> v_prefix
     OR v_n NOT BETWEEN 1 AND 10
     OR array_ndims(p_scan_paths) <> 1
     OR EXISTS (SELECT 1 FROM unnest(p_scan_paths) s(p)
                 WHERE p IS NULL OR char_length(p) > 500 OR left(p, char_length(v_prefix)) <> v_prefix OR p = p_pdf_path)
     OR (SELECT count(DISTINCT p) FROM unnest(p_scan_paths) s(p)) <> v_n THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- The stored PDF must be the one printed last.
  SELECT e.detail->>'presign_sha256' INTO v_printed
    FROM public.contract_events e
   WHERE e.contract_id = v_c.id AND e.company_id = v_company AND e.event = 'printed'
   ORDER BY e.at DESC, e.id DESC LIMIT 1;
  IF v_printed IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_printed');
  END IF;
  IF v_printed <> p_pdf_sha256 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'document_changed');
  END IF;

  IF (SELECT count(*) FROM storage.objects o
       WHERE o.bucket_id = 'booking-documents'
         AND (o.name = p_pdf_path OR o.name = ANY (p_scan_paths))) <> v_n + 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'file_missing');
  END IF;

  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  UPDATE public.contracts
     SET status = 'signed', pdf_path = p_pdf_path, pdf_sha256 = p_pdf_sha256,
         signed_at = now(), updated_at = now()
   WHERE id = v_c.id;

  INSERT INTO public.contract_signatures
    (company_id, contract_id, signer_role, signer_name, staff_profile_id, image_path, ip, user_agent,
     method, presign_sha256)
  VALUES
    (v_company, v_c.id, 'guest', btrim(p_guest_name), NULL, p_scan_paths[1], v_ip, v_ua, 'paper_scan', p_pdf_sha256),
    (v_company, v_c.id, 'staff', btrim(p_staff_name), v_profile, p_scan_paths[1], v_ip, v_ua, 'paper_scan', p_pdf_sha256);

  INSERT INTO public.contract_paper_scans (company_id, contract_id, page_no, path, uploaded_by)
  SELECT v_company, v_c.id, s.n::smallint, s.p, v_profile
    FROM unnest(p_scan_paths) WITH ORDINALITY AS s(p, n);

  INSERT INTO public.contract_events (company_id, contract_id, event, staff_profile_id, ip, user_agent, detail)
  VALUES (v_company, v_c.id, 'signed', v_profile, v_ip, v_ua,
          jsonb_build_object('pdf_sha256', p_pdf_sha256, 'method', 'paper', 'pages', v_n));

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.sign_contract_paper(uuid, text, text, text, text, text[], text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sign_contract_paper(uuid, text, text, text, text, text[], text, text) TO authenticated;

COMMIT;
