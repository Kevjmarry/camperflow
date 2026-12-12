-- Rollback for migration 161 (guest payments, part 1). Restores run_push_notifications as in 160
-- and removes the payment tables, functions, trigger, settings columns and push types.
-- Deletes every payment request: export them first if any are real.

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

DROP FUNCTION IF EXISTS public.queue_payment_overdue_pushes(uuid);
DELETE FROM public.push_outbox WHERE notification_type IN ('payment_received', 'payment_overdue');
DELETE FROM public.company_notification_settings WHERE notification_type IN ('payment_received', 'payment_overdue');
DELETE FROM public.notification_types WHERE key IN ('payment_received', 'payment_overdue');

DROP FUNCTION IF EXISTS public.get_guest_payments(text, uuid);
DROP TRIGGER IF EXISTS bookings_cancel_payments ON public.bookings;
DROP FUNCTION IF EXISTS public.cancel_booking_payments();
DROP FUNCTION IF EXISTS public.update_payment(uuid, text, numeric, date, text, text);
DROP FUNCTION IF EXISTS public.create_payment_request(uuid, text, numeric, date, text, text);
DROP FUNCTION IF EXISTS public.payment_staff();

DROP TABLE IF EXISTS public.booking_payments;
DROP TABLE IF EXISTS public.payment_number_counters;

ALTER TABLE public.vehicles DROP COLUMN IF EXISTS deposit_amount;
ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS payments_enabled,
  DROP COLUMN IF EXISTS payment_iban,
  DROP COLUMN IF EXISTS payment_bic,
  DROP COLUMN IF EXISTS payment_account_name,
  DROP COLUMN IF EXISTS payment_first_kind,
  DROP COLUMN IF EXISTS payment_first_value,
  DROP COLUMN IF EXISTS payment_first_due_days,
  DROP COLUMN IF EXISTS payment_default_method,
  DROP COLUMN IF EXISTS payment_own_invoice,
  DROP COLUMN IF EXISTS payment_invoice_email,
  DROP COLUMN IF EXISTS deposit_method,
  DROP COLUMN IF EXISTS deposit_amount,
  DROP COLUMN IF EXISTS deposit_due_days;

COMMIT;
