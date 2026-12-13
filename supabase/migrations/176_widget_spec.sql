-- 176: booking widget spec for EpicVans and every company (Kevin 2026-12-13). Adds only:
--   1. company_settings.widget_booking_months: how far ahead guests can browse and book (default 18).
--   2. company_settings.min_stay_rule: 'pickup' (default: the minimum stay of the season the pickup
--      day is in) or 'longest' (the longest minimum of all seasons the stay touches; Epic uses it).
--   3. Test your widget: a secret, expiring link for staff (company_settings.widget_test_token +
--      widget_test_expires_at). Requests sent through it are marked booking_requests.is_test,
--      are not emailed, and staff delete them with one click.
--   4. Functions for the widget (anon): get_widget_rules, check_widget_test, mark_request_test.
-- No existing function changes. No service-role key.

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN widget_booking_months smallint NOT NULL DEFAULT 18 CHECK (widget_booking_months BETWEEN 1 AND 36),
  ADD COLUMN min_stay_rule text NOT NULL DEFAULT 'pickup' CHECK (min_stay_rule IN ('pickup', 'longest')),
  ADD COLUMN widget_test_token uuid,
  ADD COLUMN widget_test_expires_at timestamptz;

ALTER TABLE public.booking_requests
  ADD COLUMN is_test boolean NOT NULL DEFAULT false;

-- Widget rules (anon): only for a public widget.
CREATE FUNCTION public.get_widget_rules(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('booking_months', cs.widget_booking_months, 'min_stay_rule', cs.min_stay_rule)
    FROM public.company_settings cs
   WHERE cs.id = p_company_id AND cs.widget_public_enabled = true
$$;
REVOKE ALL ON FUNCTION public.get_widget_rules(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_rules(uuid) TO anon, authenticated;

-- Is this a valid, unexpired test link of the company? (anon; says only true/false)
CREATE FUNCTION public.check_widget_test(p_company_id uuid, p_token uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT p_token IS NOT NULL AND cs.widget_test_token = p_token AND cs.widget_test_expires_at > now()
      FROM public.company_settings cs WHERE cs.id = p_company_id), false)
$$;
REVOKE ALL ON FUNCTION public.check_widget_test(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_widget_test(uuid, uuid) TO anon, authenticated;

-- Mark a just-sent request as a test (anon, from the widget API): needs the request's own token,
-- the company's valid test link, a pending request at most 10 minutes old.
CREATE FUNCTION public.mark_request_test(p_request_id uuid, p_token uuid, p_test_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n int;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_test_token IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  UPDATE public.booking_requests r
     SET is_test = true
    FROM public.company_settings cs
   WHERE r.id = p_request_id AND r.notify_token = p_token
     AND r.status = 'pending' AND r.created_at > now() - interval '10 minutes'
     AND cs.id = r.company_id AND cs.widget_test_token = p_test_token AND cs.widget_test_expires_at > now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', v_n = 1);
END;
$$;
REVOKE ALL ON FUNCTION public.mark_request_test(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_request_test(uuid, uuid, uuid) TO anon, authenticated;

COMMIT;
