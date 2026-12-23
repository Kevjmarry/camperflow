-- Rollback 218: removes the request address, the client address columns, the save function and
-- the confirm trigger. Renter details already filled from an address stay as they are.

BEGIN;

DROP TRIGGER IF EXISTS trg_booking_requests_address_to_booking ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_address_to_booking();
DROP FUNCTION IF EXISTS public.set_booking_request_address(uuid, uuid, text, text, text, text);

ALTER TABLE public.customers
  DROP COLUMN IF EXISTS street, DROP COLUMN IF EXISTS postal_code, DROP COLUMN IF EXISTS city, DROP COLUMN IF EXISTS country;
ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS guest_street, DROP COLUMN IF EXISTS guest_postal_code, DROP COLUMN IF EXISTS guest_city, DROP COLUMN IF EXISTS guest_country;

COMMIT;
