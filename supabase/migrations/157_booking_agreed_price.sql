-- Migration 157: agreed price on a booking (finance reports).
-- The price staff agreed with the guest for the whole booking. Optional: when empty, CamperFlow
-- uses the request's confirmed price, else the rental plus saved extras, else the price list
-- (lib/finance/bookingTotal.ts). Read and written by staff under the existing bookings RLS
-- (company-scoped); no new functions, views or grants.

BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS agreed_price numeric(10,2)
    CHECK (agreed_price IS NULL OR (agreed_price >= 0 AND agreed_price <= 99999999));

COMMENT ON COLUMN public.bookings.agreed_price IS
  'Price agreed with the guest for the whole booking (company currency). NULL = calculated.';

COMMIT;
