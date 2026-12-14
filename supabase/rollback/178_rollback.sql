-- Rollback 178: back to the 103 push trigger (every pending request) and no header check.

BEGIN;

DROP TRIGGER IF EXISTS trg_booking_request_test_from_header ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_request_test_from_header();

DROP TRIGGER IF EXISTS trg_push_on_booking_request ON public.booking_requests;
CREATE TRIGGER trg_push_on_booking_request
  AFTER INSERT ON public.booking_requests
  FOR EACH ROW
  WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION public.push_on_booking_request();

COMMIT;
