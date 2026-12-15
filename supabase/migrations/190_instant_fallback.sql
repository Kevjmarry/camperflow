-- Migration 190: instant booking falls back to a normal booking request when the card payment
-- can't be started (Stripe unavailable).
--
-- start_instant_request (189) marks the guest's new request as instant and shortens its date
-- hold to 30 minutes before the widget API asks Stripe for the Checkout page. If Stripe then
-- fails, the guest was told to try again, but their own held request blocked the dates
-- ("dates taken") for 30 minutes.
--
-- instant_fallback(request, token): the widget API turns that request back into an ordinary
-- booking request (instant off, the usual 48-hour hold from when it was sent), and the company and
-- guest get the usual request e-mails. Only with the request's secret token, only for a request
-- that is still pending, instant and unpaid, and only within 10 minutes of being sent.
-- Rollback: supabase/rollback/190_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.instant_fallback(p_request_id uuid, p_token uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL THEN RETURN false; END IF;
  UPDATE public.booking_requests
     SET instant = false, instant_total = NULL, instant_amount = NULL,
         expires_at = greatest(expires_at, created_at + interval '48 hours'), updated_at = now()
   WHERE id = p_request_id AND notify_token = p_token
     AND status = 'pending' AND instant AND instant_paid_at IS NULL
     AND created_at > now() - interval '10 minutes';
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.instant_fallback(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instant_fallback(uuid, uuid) TO anon, authenticated;

COMMIT;
