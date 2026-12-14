-- Rollback 179 (contacts cleanup). Puts back the state before 179: no merge / delete functions, no
-- blocked-request check, no friends & family or free stays. Free stays keep agreed_price 0 (set
-- them back by hand if needed); merged clients can't be split again.

BEGIN;

DROP FUNCTION IF EXISTS public.delete_customer(uuid);
DROP FUNCTION IF EXISTS public.merge_customers(uuid, uuid);

DROP TRIGGER IF EXISTS trg_booking_requests_refuse_blocked ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_refuse_blocked();
DROP FUNCTION IF EXISTS public.booking_request_blocked_client(uuid, text, text);

DROP TRIGGER IF EXISTS trg_booking_payments_free_stay ON public.booking_payments;
DROP FUNCTION IF EXISTS public.booking_payments_free_stay();

DROP TRIGGER IF EXISTS trg_bookings_free_stay ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_free_stay();

DROP TRIGGER IF EXISTS trg_customers_family_managers_only ON public.customers;
DROP FUNCTION IF EXISTS public.customers_family_managers_only();

ALTER TABLE public.bookings
  DROP COLUMN IF EXISTS free_stay_deposit,
  DROP COLUMN IF EXISTS free_stay;

ALTER TABLE public.customers
  DROP COLUMN IF EXISTS friends_family_at;

COMMIT;
