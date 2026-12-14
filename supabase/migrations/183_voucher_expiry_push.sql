-- Migration 183: gift vouchers, part V3. Agreed with Kevin 2026-12-14.
--   * Push 'voucher_expiring' to managers 30 days before a paid voucher with money left on it
--     expires (once per voucher), at 09:00 company time. Vouchers must be switched on.
--     Runs inside the hourly push job (run_push_notifications); no service-role key.
--   * The buyer gets no e-mail (decision 2026-12-14).
--   * Dedupe: push_outbox keeps the key for 30 days, and a voucher only qualifies while it
--     expires within the next 30 days, so it is never queued twice.
-- Rollback: supabase/rollback/183_rollback.sql

BEGIN;

INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order)
VALUES ('voucher_expiring', true, ARRAY['admins','managers'], 210)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.queue_voucher_expiry_pushes(p_company_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer := 0;
  r record;
BEGIN
  IF auth.uid() IS NOT NULL
     AND (p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT v.id, v.company_id, v.number, v.currency, v.expires_at,
           public.voucher_balance(v.id) AS balance, public.company_tz(v.company_id) AS tz
      FROM public.vouchers v
      JOIN public.company_settings cs ON cs.id = v.company_id
     WHERE (p_company_id IS NULL OR v.company_id = p_company_id)
       AND cs.vouchers_enabled
       AND v.status = 'active'
       AND v.expires_at IS NOT NULL
       AND v.expires_at >  (now() AT TIME ZONE public.company_tz(v.company_id))::date
       AND v.expires_at <= (now() AT TIME ZONE public.company_tz(v.company_id))::date + 30
  LOOP
    CONTINUE WHEN r.balance <= 0;
    v_total := v_total + public.push_enqueue(
      r.company_id, 'voucher_expiring', 'voucher_expiring:' || r.id,
      jsonb_build_object('voucher_id', r.id, 'number', r.number, 'amount', r.balance,
                         'currency', r.currency, 'expiry_date', r.expires_at,
                         'path', '/staff/pricing#vouchers'),
      GREATEST(((now() AT TIME ZONE r.tz)::date + time '09:00') AT TIME ZONE r.tz,
               public.notification_daytime_from(r.tz)));
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_voucher_expiry_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_voucher_expiry_pushes(uuid) TO authenticated;

-- The job: as in 161, plus queue_voucher_expiry_pushes.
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
  PERFORM public.queue_voucher_expiry_pushes(NULL);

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

COMMIT;
