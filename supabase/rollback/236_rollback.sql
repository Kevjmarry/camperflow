-- Rollback for 236_request_follows_booking.sql: removes the two triggers and their functions.
-- booking_requests and bookings otherwise stay as before 236. The one-time tidy (requests set to
-- 'cancelled' because their booking was gone or cancelled) is not undone: those requests had no
-- live booking, so putting them back to 'confirmed' would only re-block their dates.

BEGIN;

DROP TRIGGER IF EXISTS trg_booking_requests_follow_booking ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_follow_booking();

DROP TRIGGER IF EXISTS trg_bookings_cancel_request ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_cancel_request();

COMMIT;
