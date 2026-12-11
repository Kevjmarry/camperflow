-- Rollback for migration 157: remove the agreed price column.

BEGIN;

ALTER TABLE public.bookings DROP COLUMN IF EXISTS agreed_price;

COMMIT;
