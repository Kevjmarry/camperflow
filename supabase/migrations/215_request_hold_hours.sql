-- Migration 215: per-company hold time for widget booking requests (Kevin 2026-12-22).
-- Until now every request held its dates for 48 hours (booking_requests.expires_at default).
-- 1. company_settings.request_hold_hours: 24, 48 (default), 72, 120 or 168 hours. Managers set it
--    (existing company_settings policies). anon may read this one column (widget success text and
--    the request e-mails say how long the dates are held), like the other guest columns (091).
-- 2. booking_requests_set_hold (BEFORE INSERT): a new request holds its dates for its company's
--    hours. Instant booking (189) still shortens the hold to 30 minutes after the insert.
-- 3. instant_fallback (190): a failed card start falls back to the company's hold, not 48 hours.
BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS request_hold_hours integer NOT NULL DEFAULT 48
  CONSTRAINT company_settings_request_hold_hours CHECK (request_hold_hours IN (24, 48, 72, 120, 168));

GRANT SELECT (request_hold_hours) ON public.company_settings TO anon;

CREATE OR REPLACE FUNCTION public.booking_requests_set_hold()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_hours integer;
BEGIN
  SELECT cs.request_hold_hours INTO v_hours FROM public.company_settings cs WHERE cs.id = NEW.company_id;
  NEW.expires_at := now() + make_interval(hours => coalesce(v_hours, 48));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_requests_set_hold() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_requests_set_hold ON public.booking_requests;
CREATE TRIGGER trg_booking_requests_set_hold
  BEFORE INSERT ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_set_hold();

CREATE OR REPLACE FUNCTION public.instant_fallback(p_request_id uuid, p_token uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL THEN RETURN false; END IF;
  UPDATE public.booking_requests r
     SET instant = false, instant_total = NULL, instant_amount = NULL,
         expires_at = greatest(r.expires_at, r.created_at + make_interval(hours => coalesce(
           (SELECT cs.request_hold_hours FROM public.company_settings cs WHERE cs.id = r.company_id), 48))),
         updated_at = now()
   WHERE r.id = p_request_id AND r.notify_token = p_token
     AND r.status = 'pending' AND r.instant AND r.instant_paid_at IS NULL
     AND r.created_at > now() - interval '10 minutes';
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.instant_fallback(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instant_fallback(uuid, uuid) TO anon, authenticated;

COMMIT;
