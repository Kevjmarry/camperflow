-- Rollback 182: removes vouchers in the widget (order form, code field). Vouchers ordered
-- online stay (source 'widget'); vouchers already used on bookings stay used.

BEGIN;

DROP FUNCTION IF EXISTS public.get_voucher_order_payment(uuid);
DROP FUNCTION IF EXISTS public.submit_voucher_order(uuid, numeric, text, text, text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.apply_request_voucher(uuid, uuid, text, numeric);
DROP FUNCTION IF EXISTS public.check_voucher_code(uuid, text);
DROP FUNCTION IF EXISTS public.get_widget_voucher_options(uuid);
DROP FUNCTION IF EXISTS public.voucher_usable(uuid, text);
DROP FUNCTION IF EXISTS public.voucher_widget_open(uuid);

DELETE FROM public.push_outbox WHERE notification_type = 'voucher_ordered';
DELETE FROM public.company_notification_settings WHERE notification_type = 'voucher_ordered';
DELETE FROM public.notification_types WHERE key = 'voucher_ordered';

DROP TABLE IF EXISTS public.voucher_code_failures;

DROP INDEX IF EXISTS public.booking_requests_voucher_idx;
ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS voucher_id,
  DROP COLUMN IF EXISTS voucher_max;

ALTER TABLE public.company_settings DROP COLUMN IF EXISTS voucher_widget_enabled;

COMMIT;
