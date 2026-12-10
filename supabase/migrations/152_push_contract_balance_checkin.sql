-- Migration 152: three more staff pushes
--
-- New types (company on/off, audience and personal mute work as in 102), all admins + managers:
--   contract_unsigned  pickup within 48 hours (company clock) and no signed contract (tablet or
--                      paper). Only for companies with the digital_contracts add-on AND a current
--                      contract template; once per booking, in daytime.
--   balance_due        the day the balance-invoice reminder first shows on Operations: the same
--                      rules as lib/staff/operations/getOpsInvoiceReminders.ts (reminders on,
--                      split/custom payment, not sent, pickup within final_payment_due_days,
--                      not under "late bookings pay in full"). Once per booking, in daytime.
--   checkin_done       instantly when a guest first sends their online check-in
--                      (booking_renters.submitted_at set); once per booking.
--
-- Stale check: a queued contract push is dropped once a contract is signed or the booking is no
-- longer confirmed; a balance push once the invoice is marked sent, the reminder is switched off
-- or the booking is no longer confirmed.
--
-- Re-created from their live definitions: push_still_relevant (126; two cases added) and
-- run_push_notifications (127; also runs queue_contract_balance_pushes).
-- No service-role key; nothing new is callable by anon. Every query is scoped to the booking's
-- company; staff may run the queue function for their own company only.
--
-- Rollback: supabase/rollback/152_rollback.sql

BEGIN;

-- ── 1. Types ─────────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('contract_unsigned', true, ARRAY['admins','managers'], 130),
  ('balance_due',       true, ARRAY['admins','managers'], 140),
  ('checkin_done',      true, ARRAY['admins','managers'], 150)
ON CONFLICT (key) DO NOTHING;

-- ── 2. Scheduled: contract not signed, balance invoice due ───────────────────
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
           -- Balance invoice: the Operations reminder rules.
           (co.bal_on IS TRUE
            AND b.return_at >= co.now_at
            AND b.payment_type IN ('split','custom')
            AND b.balance_invoice_sent IS DISTINCT FROM true
            AND b.balance_invoice_reminder_enabled IS DISTINCT FROM false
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

-- ── 3. Instant: guest sent the online check-in ───────────────────────────────
-- Never blocks the guest's check-in: any error is only logged. Later edits do not push again
-- (same dedupe key).
CREATE OR REPLACE FUNCTION public.push_on_checkin_done()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
BEGIN
  BEGIN
    SELECT b.booking_number, b.customer_name,
           (SELECT v.name FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id = b.company_id) AS vehicle_name
    INTO v_b
    FROM public.bookings b
    WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF public.push_enqueue(
         NEW.company_id, 'checkin_done', 'checkin_done:' || NEW.booking_id,
         jsonb_build_object(
           'booking_id', NEW.booking_id,
           'booking_number', v_b.booking_number,
           'customer_name', v_b.customer_name,
           'vehicle_name', v_b.vehicle_name,
           'path', '/staff/bookings/' || NEW.booking_id
         )) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_checkin_done failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_checkin_done() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_checkin_done ON public.booking_renters;
CREATE TRIGGER trg_push_on_checkin_done
  AFTER INSERT OR UPDATE OF submitted_at ON public.booking_renters
  FOR EACH ROW
  WHEN (NEW.submitted_at IS NOT NULL)
  EXECUTE FUNCTION public.push_on_checkin_done();

-- ── 4. Stale check: as in 126, plus contract_unsigned and balance_due ────────
CREATE OR REPLACE FUNCTION public.push_still_relevant(p_type text, p_payload jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_type = 'missed_handover' THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status IN ('confirmed','on_rent') AND NOT ob.handover_checklist_done)
    WHEN p_type = 'handover_tomorrow' THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status = 'confirmed' AND NOT ob.handover_checklist_done)
    WHEN p_type IN ('return_today','overdue_return') THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status IN ('confirmed','on_rent') AND NOT ob.return_checklist_done)
    WHEN p_type IN ('new_booking_request','request_expiring') THEN EXISTS (
      SELECT 1 FROM public.booking_requests br
      WHERE br.id = (p_payload->>'request_id')::uuid AND br.status = 'pending')
    WHEN p_type = 'booking_cancelled' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = (p_payload->>'booking_id')::uuid AND b.status = 'cancelled')
    WHEN p_type IN ('compliance_due_soon','compliance_expired') THEN EXISTS (
      SELECT 1 FROM public.vehicle_compliance vc
      WHERE vc.id = (p_payload->>'compliance_id')::uuid
        AND vc.expiry_date = (p_payload->>'expiry_date')::date
        AND NOT EXISTS (SELECT 1 FROM public.vehicle_compliance vc2
                         WHERE vc2.vehicle_id = vc.vehicle_id
                           AND vc2.compliance_type_id = vc.compliance_type_id
                           AND vc2.expiry_date > vc.expiry_date))
    WHEN p_type = 'vehicle_issue_reported' THEN EXISTS (
      SELECT 1 FROM public.vehicle_issues vi
      WHERE vi.id = (p_payload->>'issue_id')::uuid AND NOT vi.resolved)
    WHEN p_type = 'guest_report' THEN EXISTS (
      SELECT 1 FROM public.guest_reports gr
      WHERE gr.id = (p_payload->>'report_id')::uuid AND gr.status = 'open')
    WHEN p_type = 'contract_unsigned' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = (p_payload->>'booking_id')::uuid AND b.status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM public.contracts c
                         WHERE c.booking_id = b.id AND c.company_id = b.company_id AND c.status = 'signed'))
    WHEN p_type = 'balance_due' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = (p_payload->>'booking_id')::uuid AND b.status = 'confirmed'
        AND b.balance_invoice_sent IS DISTINCT FROM true
        AND b.balance_invoice_reminder_enabled IS DISTINCT FROM false)
    ELSE true
  END
$$;
REVOKE ALL ON FUNCTION public.push_still_relevant(text, jsonb) FROM PUBLIC, anon, authenticated;

-- ── 5. The job: as in 127, plus queue_contract_balance_pushes ────────────────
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
