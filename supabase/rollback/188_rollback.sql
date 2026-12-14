-- Rollback 188: remove "booking for a company" from widget requests.
-- Renter details already copied to bookings stay (they are ordinary renter details).
-- Deploy the app without the set_request_company call first (the widget then just skips it).

BEGIN;
DROP FUNCTION IF EXISTS public.set_request_company(uuid, uuid, jsonb);
ALTER TABLE public.booking_requests DROP COLUMN IF EXISTS guest_company;
COMMIT;
