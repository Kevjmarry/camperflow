-- Rollback for migration 118 (paper signing). Removes sign_contract_paper and the signed-pages
-- table, and puts log_contract_event back as it is live now (migration 109: 'printed' only on a
-- signed contract). Contracts already signed on paper stay signed; their uploaded pages stay in
-- storage, but the list of pages (contract_paper_scans) is removed.

BEGIN;

DROP FUNCTION IF EXISTS public.sign_contract_paper(uuid, text, text, text, text, text[], text, text);
DROP TABLE IF EXISTS public.contract_paper_scans;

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

COMMIT;
