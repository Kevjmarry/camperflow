-- 236: An approved request follows its booking, approved by Kevin 2026-12-31.
--
-- Bug: approving a request (099) makes a booking and marks the request 'confirmed'. Deleting the
-- booking set the request's booking_id to NULL (ON DELETE SET NULL) but left it 'confirmed', and
-- cancelling the booking left it 'confirmed' too. The widget counts confirmed requests as held
-- (get_widget_request_options 'held', 119), so those dates stayed booked, and the open-request
-- index (097) refused new requests for them. Seen on Epic: Fiat Ducato 6-13 Mar 2027.
--
-- 1. booking_requests_follow_booking (BEFORE UPDATE on booking_requests): when booking_id goes
--    from a booking to NULL (the booking was deleted), a confirmed request becomes 'cancelled'.
-- 2. bookings_cancel_request (AFTER UPDATE OF status on bookings): when a booking becomes
--    'cancelled', its confirmed request(s) in the same company become 'cancelled'.
-- 3. One-time tidy: confirmed requests still to come (return_date >= yesterday) whose booking is
--    gone or cancelled become 'cancelled'. Past ones are left as they are.
-- Status changes send no e-mails or pushes (those fire on insert / staff actions only).
-- bookings_cancel_request is SECURITY DEFINER (staff may not have UPDATE on booking_requests) and
-- stays inside the booking's own company; neither function is callable by anyone (REVOKE).
-- No new policies, nothing for anon, no service-role key, get_widget_request_options unchanged.
-- Rollback: supabase/rollback/236_rollback.sql

BEGIN;

-- 1. Booking deleted -> its confirmed request is cancelled.
CREATE OR REPLACE FUNCTION public.booking_requests_follow_booking()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.booking_id IS NOT NULL AND NEW.booking_id IS NULL AND NEW.status = 'confirmed' THEN
    NEW.status := 'cancelled';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.booking_requests_follow_booking() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_booking_requests_follow_booking ON public.booking_requests;
CREATE TRIGGER trg_booking_requests_follow_booking
  BEFORE UPDATE ON public.booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.booking_requests_follow_booking();

-- 2. Booking cancelled -> its confirmed request is cancelled.
CREATE OR REPLACE FUNCTION public.bookings_cancel_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'cancelled'::booking_status AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE public.booking_requests r
       SET status = 'cancelled'
     WHERE r.booking_id = NEW.id
       AND r.company_id = NEW.company_id
       AND r.status = 'confirmed';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_cancel_request() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_cancel_request ON public.bookings;
CREATE TRIGGER trg_bookings_cancel_request
  AFTER UPDATE OF status ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_cancel_request();

-- 3. One-time tidy of leftovers still holding dates.
UPDATE public.booking_requests r
   SET status = 'cancelled'
 WHERE r.status = 'confirmed'
   AND r.return_date >= current_date - 1
   AND (r.booking_id IS NULL
        OR EXISTS (SELECT 1 FROM public.bookings b
                    WHERE b.id = r.booking_id AND b.company_id = r.company_id
                      AND b.status = 'cancelled'::booking_status));

COMMIT;
