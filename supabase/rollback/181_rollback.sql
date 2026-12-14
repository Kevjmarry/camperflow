-- Rollback 181: removes gift vouchers. Voucher payments on bookings are deleted (they would break
-- the 162 kind / method checks); every other payment stays as it was.

BEGIN;

DROP FUNCTION IF EXISTS public.release_voucher_payment(uuid);
DROP FUNCTION IF EXISTS public.redeem_voucher(uuid, text, numeric);
DROP FUNCTION IF EXISTS public.update_voucher(uuid, text, text, date);
DROP FUNCTION IF EXISTS public.create_voucher(numeric, text, text, text, text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.voucher_balance(uuid);

DELETE FROM public.booking_payments WHERE kind = 'voucher' OR method = 'voucher' OR voucher_id IS NOT NULL;

ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_voucher_link;
ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_kind_check;
ALTER TABLE public.booking_payments ADD CONSTRAINT booking_payments_kind_check
  CHECK (kind IN ('first', 'balance', 'full', 'deposit', 'custom'));
ALTER TABLE public.booking_payments DROP CONSTRAINT IF EXISTS booking_payments_method_check;
ALTER TABLE public.booking_payments ADD CONSTRAINT booking_payments_method_check
  CHECK (method IN ('transfer', 'cash', 'card'));
DROP INDEX IF EXISTS public.booking_payments_voucher_idx;
ALTER TABLE public.booking_payments DROP COLUMN IF EXISTS voucher_id;

DROP TABLE IF EXISTS public.voucher_number_counters;
DROP TABLE IF EXISTS public.vouchers;

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS vouchers_enabled,
  DROP COLUMN IF EXISTS voucher_min_amount,
  DROP COLUMN IF EXISTS voucher_validity_months,
  DROP COLUMN IF EXISTS voucher_vat_mode,
  DROP COLUMN IF EXISTS voucher_terms;

COMMIT;
