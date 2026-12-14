-- 178: A request sent through the staff "Test your widget" link (176) is marked TEST when it is
-- saved, so the "new booking request" push is not sent for it.
--
-- The widget API knows the test token before it saves the request and sends it as the request
-- header x-cf-widget-test. A BEFORE INSERT trigger reads it (PostgREST request.headers), checks it
-- against the company's unexpired test token and sets is_test. The push trigger (103) then skips
-- TEST requests. mark_request_test (176) stays as it is. No service-role key.

BEGIN;

CREATE FUNCTION public.booking_request_test_from_header()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token text;
BEGIN
  BEGIN
    v_token := current_setting('request.headers', true)::json ->> 'x-cf-widget-test';
  EXCEPTION WHEN OTHERS THEN
    v_token := NULL;
  END;
  IF v_token ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND EXISTS (SELECT 1 FROM public.company_settings cs
                  WHERE cs.id = NEW.company_id
                    AND cs.widget_test_token = v_token::uuid
                    AND cs.widget_test_expires_at > now()) THEN
    NEW.is_test := true;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_request_test_from_header() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_booking_request_test_from_header
  BEFORE INSERT ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_request_test_from_header();

DROP TRIGGER IF EXISTS trg_push_on_booking_request ON public.booking_requests;
CREATE TRIGGER trg_push_on_booking_request
  AFTER INSERT ON public.booking_requests
  FOR EACH ROW
  WHEN (NEW.status = 'pending' AND NOT NEW.is_test)
  EXECUTE FUNCTION public.push_on_booking_request();

COMMIT;
