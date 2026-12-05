-- Rollback for migration 125 (returning-guest / rebook discount).
-- 125 only adds objects, so this removes them. Requests keep their stored estimate; the
-- discount columns go.

BEGIN;

DROP FUNCTION IF EXISTS public.apply_rebook_discount(uuid, uuid, uuid, numeric);
DROP FUNCTION IF EXISTS public.get_rebook_offer(uuid, uuid);
DROP FUNCTION IF EXISTS public.get_guest_rebook(text, uuid);
DROP FUNCTION IF EXISTS public.rebook_used(uuid, uuid);
DROP FUNCTION IF EXISTS public.rebook_settings(uuid);

DROP INDEX IF EXISTS public.booking_requests_rebook;
ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS discount_amount,
  DROP COLUMN IF EXISTS discount_percent,
  DROP COLUMN IF EXISTS rebook_booking_id;

DROP INDEX IF EXISTS public.bookings_rebook_code;
ALTER TABLE public.bookings DROP COLUMN IF EXISTS rebook_code;

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS rebook_discount_months,
  DROP COLUMN IF EXISTS rebook_discount_percent,
  DROP COLUMN IF EXISTS rebook_discount_enabled;

COMMIT;
