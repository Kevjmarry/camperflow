-- Migration 220: no "balance due" push for bookings CamperFlow already handles (review follow-up to 219,
-- 2026-12-23).
--
-- 219 widened the balance_due push to every "Not set" booking. Widget bookings at companies with guest
-- payments + automatic balance are "Not set", so a booking paid with one "full" payment request (or whose
-- balance request CamperFlow already sent, or that waits for its automatic balance day) could get a
-- push, though Operations correctly shows no reminder for it. Now the push skips the same bookings as
-- Operations (balanceHandledByCamperFlow in lib/payments/balanceTask.ts): company has payments on, not
-- its own invoices, automatic balance on, and the booking has a live balance/full request, or all its
-- live first/custom requests are paid. Same body as 219 otherwise. Function only, no data change.
--
-- Rollback: supabase/rollback/220_balance_push_auto_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.queue_contract_balance_pushes(p_company_id uuid DEFAULT NULL)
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
    WITH co AS (
      SELECT cs.id AS company_id,
             COALESCE(NULLIF(cs.company_timezone, ''), 'UTC') AS tz,
             public.get_company_now(cs.id) AS now_at,
             cs.final_payment_reminders_enabled AS bal_on,
             COALESCE(cs.final_payment_due_days, 30) AS due_days,
             cs.final_payment_urgent_days AS urgent_days,
             -- 220: CamperFlow sends the balance request itself (guest payments, automatic balance, its own pro forma).
             (cs.payments_enabled IS TRUE AND cs.payment_own_invoice IS NOT TRUE AND cs.payment_auto_balance IS TRUE) AS auto_balance,
             public.company_has_addon(cs.id, 'digital_contracts')
               AND EXISTS (SELECT 1 FROM public.legal_documents d
                            WHERE d.company_id = cs.id AND d.kind = 'contract' AND d.retired_at IS NULL) AS uses_contracts
      FROM public.company_settings cs
      WHERE p_company_id IS NULL OR cs.id = p_company_id
    )
    SELECT b.id, b.company_id, b.booking_number, b.customer_name, b.pickup_at,
           (SELECT v.name FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id = b.company_id) AS vehicle_name,
           co.tz,
           -- Contract not signed: pickup within the next 48 hours.
           (co.uses_contracts
            AND b.pickup_at > co.now_at AND b.pickup_at <= co.now_at + interval '48 hours'
            AND NOT EXISTS (SELECT 1 FROM public.contracts c
                             WHERE c.booking_id = b.id AND c.company_id = b.company_id AND c.status = 'signed')
           ) AS contract_due,
           -- Balance invoice: the Operations reminder rules. Migration 219: every booking with a balance
           -- to pay ("Not set" included), not only split or custom; not 100% upfront or a special arrangement.
           (co.bal_on IS TRUE
            AND b.return_at >= co.now_at
            AND b.payment_type IS DISTINCT FROM 'full'
            AND b.free_stay IS DISTINCT FROM true
            AND b.balance_invoice_sent IS DISTINCT FROM true
            AND b.balance_invoice_reminder_enabled IS DISTINCT FROM false
            -- 220: not when CamperFlow handles it, the same as Operations (lib/payments/balanceTask.ts):
            -- a balance or full request exists, or every first/custom request is paid (balance waits for its day).
            AND NOT (co.auto_balance AND EXISTS (
                  SELECT 1 FROM public.booking_payments p
                   WHERE p.booking_id = b.id AND p.company_id = b.company_id
                     AND p.status <> 'cancelled' AND p.kind <> 'deposit')
                AND (EXISTS (
                       SELECT 1 FROM public.booking_payments p
                        WHERE p.booking_id = b.id AND p.company_id = b.company_id
                          AND p.status <> 'cancelled' AND p.kind IN ('balance', 'full'))
                     OR NOT EXISTS (
                       SELECT 1 FROM public.booking_payments p
                        WHERE p.booking_id = b.id AND p.company_id = b.company_id
                          AND p.kind <> 'deposit' AND p.status IN ('requested', 'partly_paid'))))
            AND (b.pickup_at AT TIME ZONE co.tz)::date - (co.now_at AT TIME ZONE co.tz)::date <= co.due_days
            AND NOT (co.urgent_days IS NOT NULL AND co.urgent_days > 0
                     AND b.created_at IS NOT NULL
                     AND b.source_type IS DISTINCT FROM 'bookingmood_csv'
                     AND (b.pickup_at AT TIME ZONE co.tz)::date - (b.created_at AT TIME ZONE co.tz)::date <= co.urgent_days)
           ) AS balance_due
    FROM co
    JOIN public.bookings b ON b.company_id = co.company_id
    WHERE b.status = 'confirmed'
      AND b.pickup_at IS NOT NULL
      AND b.return_at >= co.now_at
  LOOP
    IF r.contract_due THEN
      v_total := v_total + public.push_enqueue(
        r.company_id, 'contract_unsigned', 'contract_unsigned:' || r.id,
        jsonb_build_object('booking_id', r.id, 'booking_number', r.booking_number, 'customer_name', r.customer_name,
                           'vehicle_name', r.vehicle_name,
                           'pickup_date', to_char(r.pickup_at AT TIME ZONE r.tz, 'YYYY-MM-DD'),
                           'path', '/staff/bookings/' || r.id),
        public.notification_daytime_from(r.tz));
    END IF;
    IF r.balance_due THEN
      v_total := v_total + public.push_enqueue(
        r.company_id, 'balance_due', 'balance_due:' || r.id,
        jsonb_build_object('booking_id', r.id, 'booking_number', r.booking_number, 'customer_name', r.customer_name,
                           'vehicle_name', r.vehicle_name,
                           'pickup_date', to_char(r.pickup_at AT TIME ZONE r.tz, 'YYYY-MM-DD'),
                           'path', '/staff/bookings/' || r.id || '#reminders'),
        public.notification_daytime_from(r.tz));
    END IF;
  END LOOP;

  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_contract_balance_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_contract_balance_pushes(uuid) TO authenticated;

COMMIT;
