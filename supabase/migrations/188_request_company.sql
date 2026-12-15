-- 188: Booking for a company from the widget (competitor gap work, approved by Kevin 2026-12-14).
--
-- The widget has a "Booking for a company" tick with the company name, company ID, tax ID and
-- VAT ID (all countries: the guest types their own numbers, nothing is checked against a register).
--   * booking_requests.guest_company: those details, a small JSON object.
--   * set_request_company(): called by the widget API right after submit_booking_request, with the
--     request's secret token, like set_request_attribution (158): only once per request, only within
--     10 minutes, only the four known keys, trimmed and length-limited.
--   * When a manager approves the request, the app copies them to the booking's renter details
--     (booking_renters, renter_type 'company', not marked as checked in), so the contract and the
--     guest's online check-in start with them.
-- SECURITY DEFINER with the token check inside; EXECUTE for anon and authenticated only.
-- No service-role key. Rollback: supabase/rollback/188_rollback.sql

BEGIN;

ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS guest_company jsonb
    CHECK (guest_company IS NULL OR (jsonb_typeof(guest_company) = 'object' AND char_length(guest_company::text) <= 800));

COMMENT ON COLUMN public.booking_requests.guest_company IS
  '188: booking for a company: {name, ico, dic, ic_dph} typed by the guest in the widget.';

CREATE OR REPLACE FUNCTION public.set_request_company(
  p_request_id uuid,
  p_token      uuid,
  p_company    jsonb
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req   record;
  v_clean jsonb := '{}'::jsonb;
  v_key   text;
  v_val   text;
  v_max   int;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_company IS NULL OR jsonb_typeof(p_company) <> 'object' THEN
    RETURN false;
  END IF;

  SELECT r.id, r.created_at, r.guest_company
    INTO v_req
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token;
  IF NOT FOUND OR v_req.guest_company IS NOT NULL OR v_req.created_at < now() - interval '10 minutes' THEN
    RETURN false;
  END IF;

  FOREACH v_key IN ARRAY ARRAY['name', 'ico', 'dic', 'ic_dph'] LOOP
    IF jsonb_typeof(p_company -> v_key) = 'string' THEN
      v_val := btrim(p_company ->> v_key);
      -- No CASE inside the IF: PL/pgSQL ends an IF condition at the first THEN.
      v_max := CASE WHEN v_key = 'name' THEN 200 ELSE 20 END;
      IF v_val <> '' AND v_val !~ '[<>[:cntrl:]]' AND char_length(v_val) <= v_max THEN
        v_clean := v_clean || jsonb_build_object(v_key, v_val);
      END IF;
    END IF;
  END LOOP;

  -- A company needs at least its name.
  IF NOT (v_clean ? 'name') THEN
    RETURN false;
  END IF;

  UPDATE public.booking_requests SET guest_company = v_clean WHERE id = v_req.id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.set_request_company(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_request_company(uuid, uuid, jsonb) TO anon, authenticated;

COMMIT;
