-- Migration 216: the widget asks "I use WhatsApp on this number" (Kevin 2026-12-23).
-- The answer feeds the existing WhatsApp rule (153): yes = staff see only "Send on WhatsApp",
-- no = only "Copy message", unknown (older requests, staff-made bookings) = both.
-- 1. booking_requests.guest_whatsapp: true / false / null (not asked).
-- 2. set_booking_request_whatsapp(id, token, whatsapp): the widget route saves the answer right
--    after submit_booking_request. Needs the request's secret notify_token, only while the
--    request is pending and at most 15 minutes old (like claim_booking_request_notification, 097).
--    No change to the big request functions.
-- 3. booking_requests_whatsapp_to_booking (AFTER UPDATE): when a request is confirmed into a
--    booking, the answer becomes the booking's WhatsApp setting (staff_metadata.whatsapp_optin),
--    unless staff already set one. Staff can still change it on the booking. Same company only.
BEGIN;

ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS guest_whatsapp boolean;

CREATE OR REPLACE FUNCTION public.set_booking_request_whatsapp(p_request_id uuid, p_token uuid, p_whatsapp boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_whatsapp IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.booking_requests r
     SET guest_whatsapp = p_whatsapp
   WHERE r.id = p_request_id
     AND r.notify_token = p_token
     AND r.status = 'pending'
     AND r.created_at > now() - interval '15 minutes';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.set_booking_request_whatsapp(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_booking_request_whatsapp(uuid, uuid, boolean) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.booking_requests_whatsapp_to_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.booking_id IS NOT NULL AND NEW.guest_whatsapp IS NOT NULL
     AND (OLD.booking_id IS DISTINCT FROM NEW.booking_id OR OLD.status IS DISTINCT FROM NEW.status) THEN
    UPDATE public.bookings b
       SET staff_metadata = coalesce(b.staff_metadata, '{}'::jsonb) || jsonb_build_object('whatsapp_optin', NEW.guest_whatsapp)
     WHERE b.id = NEW.booking_id
       AND b.company_id = NEW.company_id
       AND NOT (coalesce(b.staff_metadata, '{}'::jsonb) ? 'whatsapp_optin');
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_requests_whatsapp_to_booking() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_requests_whatsapp_to_booking ON public.booking_requests;
CREATE TRIGGER trg_booking_requests_whatsapp_to_booking
  AFTER UPDATE OF status, booking_id ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_whatsapp_to_booking();

COMMIT;
