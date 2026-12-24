-- Rollback for migration 216 (widget contact details: WhatsApp answer + first name / surname).
-- Nothing existed before 216, so this only removes what 216 added. The one-field names
-- (customers.full_name, booking_requests.guest_name) were never changed by 216's backfill and stay.
-- Bookings keep any whatsapp_optin already copied (the same key staff set by hand).
BEGIN;
DROP TRIGGER IF EXISTS trg_booking_requests_details_to_booking ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_details_to_booking();
DROP FUNCTION IF EXISTS public.set_booking_request_details(uuid, uuid, boolean, text, text);
DROP TRIGGER IF EXISTS trg_booking_requests_sync_names ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_sync_names();
DROP TRIGGER IF EXISTS trg_customers_sync_names ON public.customers;
DROP FUNCTION IF EXISTS public.customers_sync_names();
DROP FUNCTION IF EXISTS public.split_person_name(text);
ALTER TABLE public.customers DROP COLUMN IF EXISTS last_name, DROP COLUMN IF EXISTS first_name;
ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS guest_last_name, DROP COLUMN IF EXISTS guest_first_name, DROP COLUMN IF EXISTS guest_whatsapp;
COMMIT;
