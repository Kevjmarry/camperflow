-- Rollback for migration 163: removes the trigger and its function (both new in 163).
-- The one-off backfill (balance_invoice_sent = true where a live balance/full request existed)
-- is not reversed: those bookings did have their balance requested. Staff can untick it per booking.
BEGIN;
DROP TRIGGER IF EXISTS booking_payments_balance_sent ON public.booking_payments;
DROP FUNCTION IF EXISTS public.sync_balance_invoice_sent();
COMMIT;
