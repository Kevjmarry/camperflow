-- Rollback of 250 (staff pushes). 250 only ADDS triggers and push types, so this only drops them.
-- "Time off request" pushes already queued keep the Team page as their link.

BEGIN;

DROP TRIGGER IF EXISTS trg_push_on_staff_payout ON public.staff_payouts;
DROP FUNCTION IF EXISTS public.push_on_staff_payout();

DROP TRIGGER IF EXISTS trg_push_outbox_time_off_path ON public.push_outbox;
DROP FUNCTION IF EXISTS public.push_outbox_time_off_path();

DROP TRIGGER IF EXISTS trg_push_on_time_off_change ON public.staff_unavailability;
DROP FUNCTION IF EXISTS public.push_on_time_off_change();

DELETE FROM public.push_outbox WHERE notification_type IN ('time_off_decided', 'time_off_cancelled', 'pay_recorded');
DELETE FROM public.company_notification_settings WHERE notification_type IN ('time_off_decided', 'time_off_cancelled', 'pay_recorded');
DELETE FROM public.notification_types WHERE key IN ('time_off_decided', 'time_off_cancelled', 'pay_recorded');

COMMIT;
