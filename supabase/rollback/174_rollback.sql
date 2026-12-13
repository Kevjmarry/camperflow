-- Rollback for 174_booking_discount.sql: removes the manual booking discount columns (values are lost).
BEGIN;
ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_discount_percent,
  DROP CONSTRAINT IF EXISTS bookings_discount_pair,
  DROP COLUMN IF EXISTS discount_note,
  DROP COLUMN IF EXISTS discount_value,
  DROP COLUMN IF EXISTS discount_type;
COMMIT;
