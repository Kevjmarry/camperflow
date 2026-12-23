-- Rollback for migration 216 (request WhatsApp answer). Nothing existed before 216, so this only
-- removes what 216 added. Bookings keep any whatsapp_optin already copied (same key staff set).
BEGIN;
DROP TRIGGER IF EXISTS trg_booking_requests_whatsapp_to_booking ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_whatsapp_to_booking();
DROP FUNCTION IF EXISTS public.set_booking_request_whatsapp(uuid, uuid, boolean);
ALTER TABLE public.booking_requests DROP COLUMN IF EXISTS guest_whatsapp;
COMMIT;
