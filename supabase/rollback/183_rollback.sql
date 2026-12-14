-- Rollback 183: removes the voucher expiry push. The push job goes back to its 161 definition
-- (the live one before 183).

BEGIN;

CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);
  PERFORM public.queue_booking_reminder_pushes(NULL);
  PERFORM public.queue_compliance_pushes(NULL);
  PERFORM public.queue_guest_reminder_pushes(NULL);
  PERFORM public.queue_contract_balance_pushes(NULL);
  PERFORM public.queue_plan_trial_pushes(NULL);
  PERFORM public.queue_payment_overdue_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_subscriptions s
  USING public.bookings b
  WHERE b.id = s.booking_id
    AND (b.status = 'cancelled' OR b.return_at < now() - interval '7 days');

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now())
     OR EXISTS (SELECT 1 FROM public.guest_push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM public.push_wake_delivery();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.queue_voucher_expiry_pushes(uuid);

DELETE FROM public.push_outbox WHERE notification_type = 'voucher_expiring';
DELETE FROM public.company_notification_settings WHERE notification_type = 'voucher_expiring';
DELETE FROM public.notification_types WHERE key = 'voucher_expiring';

COMMIT;
