-- 238: Booking edge cases from the Fable audit, approved by Kevin 2026-12-31 (groups A-E).
--
-- All changes stay inside the row's own company; nothing new for anon; no new service-role use
-- (the instant-booking webhook already uses it, approved with "Full Stripe now").
--
-- A. Serious
--   A1. reserve_booking_equipment also works for the instant-booking webhook (no staff user): the
--       company comes from the booking. Before, every paid instant booking lost its extras,
--       package and fee lines, and its stock hold stayed on the request.
--   A2. equipment_holds_follow_booking: a moved booking keeps a counted extra only when stock is
--       free on the new dates (before: always kept, so stock 1 could go to two bookings). An
--       override hold (staff, with a reason) is kept.
--   A3. A handover or return checklist cannot be completed on a cancelled or draft booking
--       (before: completed silently, the booking stayed cancelled and the van looked free).
--       A completed checklist keeps its van when the booking's van changes.
--   A4. A van that is not active (sold / archived) gets no booking: Approve answers
--       'vehicle_inactive', an instant payment is kept with instant_issue 'vehicle_inactive' (staff
--       refund), and a booking can't be set back to active or moved onto such a van.
-- B. Money
--   B1. Cancelling a booking (or making it a special arrangement) gives its voucher back unless
--       the voucher's invoice was already sent.
--   B2. update_payment: any paid row of a cancelled booking can be marked refund due / refunded
--       (before: deposits only). payment_system_mark: a Stripe refund of any card payment is
--       recorded (before: deposits and paid-twice rows only). Vouchers are released, not refunded.
--   B3. Un-cancel does not count a discount code again when that code is used up meanwhile (the
--       request then stays cancelled; the booking keeps its price; the booking page says so).
--   B4. The booking currency can't change while payment requests are open or vouchers in that
--       currency are waiting or active.
--   B5. get_guest_booking leaves out the old price kept after a date change.
-- C. Reminders and messages
--   C1. Moving a booking (dates or van) removes its queued and sent date reminders (staff:
--       handover tomorrow, return today, overdue return, missed handover, balance due) so they are
--       queued again for the new dates, and its queued guest reminders (they carry the old time
--       and van).
--   C2. bookings_reset_pickup_reminder (237) also resets the WhatsApp "sent" ticks: pre-arrival
--       when the pickup day changes, return prep when the return day changes.
-- E. Dates and guest pages
--   E1. submit_booking_request also checks the exact times (a booking returned later than the
--       company's usual time), as Approve does since 237.
--   E2. A draft booking's guest pages take no slot choice and no check-in (as cancelled).
--   E3. A draft contract's saved values are cleared when the booking's dates, van, sites or
--       one-way fee change, wherever the change comes from (form, import, guest slot, sites).
--
-- Rollback: supabase/rollback/238_rollback.sql

BEGIN;

-- ── A4 (instant). A new instant issue ───────────────────────────────────────
ALTER TABLE public.booking_requests DROP CONSTRAINT IF EXISTS booking_requests_instant_issue_check;
ALTER TABLE public.booking_requests ADD CONSTRAINT booking_requests_instant_issue_check
  CHECK (instant_issue IS NULL OR instant_issue IN ('dates_taken', 'not_pending', 'blocked_client', 'currency', 'vehicle_inactive'));

-- ── Text patches of live definitions: exact number of matches each ──────────
DO $do$
DECLARE
  item record;
  fn   oid;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      (1, 'reserve_booking_equipment', 1,
       $a$v_company  uuid := public.current_staff_company_id();$a$,
       $r$v_company  uuid := coalesce(public.current_staff_company_id(), CASE WHEN auth.role() = 'service_role' THEN (SELECT bk0.company_id FROM public.bookings bk0 WHERE bk0.id = p_booking_id) END); /* [238] also the instant-booking webhook (no staff user) */$r$),
      (2, 'confirm_booking_request', 1,
       $a$v_number := 'BK-'$a$,
       $r$IF NOT EXISTS (SELECT 1 FROM public.vehicles vv WHERE vv.id = v_req.vehicle_id AND vv.company_id = v_req.company_id AND vv.lifecycle_status = 'active') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'vehicle_inactive'); /* [238] sold or archived van */
  END IF;
  v_number := 'BK-'$r$),
      (3, 'confirm_instant_request', 1,
       $a$-- Still free? (The hold may have run out while the guest paid.)$a$,
       $r$IF NOT EXISTS (SELECT 1 FROM public.vehicles vv WHERE vv.id = v_req.vehicle_id AND vv.company_id = v_req.company_id AND vv.lifecycle_status = 'active') THEN
    UPDATE public.booking_requests SET instant_issue = 'vehicle_inactive' WHERE id = v_req.id; /* [238] sold or archived van: paid, staff refund */
    RETURN jsonb_build_object('ok', false, 'error', 'vehicle_inactive');
  END IF;
  -- Still free? (The hold may have run out while the guest paid.)$r$),
      (4, 'update_payment', 1,
       $a$IF (v_p.kind <> 'deposit' AND v_p.refund_status IS NULL) OR v_p.paid_amount <= 0 THEN$a$,
       $r$IF (v_p.kind <> 'deposit' AND v_p.refund_status IS NULL AND NOT EXISTS (SELECT 1 FROM public.bookings bx WHERE bx.id = v_p.booking_id AND bx.company_id = v_p.company_id AND bx.status = 'cancelled')) OR v_p.kind = 'voucher' OR v_p.paid_amount <= 0 THEN /* [238] any paid row of a cancelled booking */$r$),
      (5, 'payment_system_mark', 1,
       $a$IF v_p.kind = 'deposit' OR v_p.refund_status IS NOT NULL THEN$a$,
       $r$IF v_p.kind = 'deposit' OR v_p.refund_status IS NOT NULL OR v_p.kind <> 'voucher' THEN /* [238] a Stripe refund of any card payment */$r$),
      (6, 'get_guest_booking', 1,
       $a$    b.staff_metadata,$a$,
       $r$    b.staff_metadata #- '{booking_request,final_price_before_change}' /* [238] staff only */,$r$),
      (7, 'get_guest_slots', 1,
       $a$v_locked := v_b.status = 'cancelled' OR v_b.status = 'completed'$a$,
       $r$v_locked := v_b.status = 'cancelled' OR v_b.status = 'completed' OR v_b.status = 'draft' /* [238] */$r$),
      (8, 'guest_choose_slot', 1,
       $a$IF v_b.status IN ('cancelled', 'completed') OR (p_kind = 'pickup'$a$,
       $r$IF v_b.status IN ('cancelled', 'completed', 'draft') /* [238] */ OR (p_kind = 'pickup'$r$),
      (9, 'guest_save_checkin', 1,
       $a$IF v_b.status = 'cancelled' OR v_b.return_at <$a$,
       $r$IF v_b.status IN ('cancelled', 'draft') /* [238] */ OR v_b.return_at <$r$),
      (10, 'submit_booking_request', 1,
       $a$  -- Dates free? Bookings: pickup day up to (not including) the return day.$a$,
       $r$  -- [238] the exact times too (a booking returned later than the company's usual time).
  SELECT * INTO v_start, v_end FROM public.equipment_request_period(p_company_id, p_pickup_date, p_return_date);
  IF EXISTS (SELECT 1 FROM public.bookings b
              WHERE b.company_id = p_company_id AND b.vehicle_id = p_vehicle_id
                AND b.status NOT IN ('draft', 'cancelled')
                AND tstzrange(b.pickup_at, b.return_at, '[)') && tstzrange(v_start, v_end, '[)')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  END IF;
  -- Dates free? Bookings: pickup day up to (not including) the return day.$r$)
    ) AS t(step, fname, expected, anchor, repl)
    ORDER BY step
  LOOP
    SELECT CASE WHEN count(*) = 1 THEN min(p.oid) END INTO fn
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname = 'public' AND p.proname = item.fname;
    IF fn IS NULL THEN
      RAISE EXCEPTION '238: expected exactly one public.% function', item.fname;
    END IF;
    def := pg_get_functiondef(fn);
    IF position('[238]' IN def) > 0 THEN
      RAISE EXCEPTION '238: % already has the [238] change', item.fname;
    END IF;
    n := (length(def) - length(replace(def, item.anchor, ''))) / length(item.anchor);
    IF n <> item.expected THEN
      RAISE EXCEPTION '238: % expected % match(es) of the anchor, found %; the live definition differs', item.fname, item.expected, n;
    END IF;
    EXECUTE replace(def, item.anchor, item.repl);
  END LOOP;
END
$do$;

-- The webhook calls it with the service key (no staff user).
GRANT EXECUTE ON FUNCTION public.reserve_booking_equipment(uuid, jsonb, uuid, jsonb, integer, integer, text) TO service_role;

-- ── A2. Moved holds keep counted stock honest ───────────────────────────────
-- Live definition from 116_extras_stock.sql; changed: the stock check after the move.
CREATE OR REPLACE FUNCTION public.equipment_holds_follow_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  h    record;
  u    record;
  gone boolean;
BEGIN
  IF NEW.pickup_at IS NULL OR NEW.return_at IS NULL OR NEW.return_at <= NEW.pickup_at THEN
    DELETE FROM public.equipment_holds WHERE booking_id = NEW.id;
    RETURN NULL;
  END IF;
  -- [238] one stock change at a time per company, as equipment_reserve.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.company_id::text, 116));
  FOR h IN SELECT eh.id, eh.extra_id, eh.unit_id, eh.override_reason, x.turnaround_minutes
             FROM public.equipment_holds eh
             JOIN public.extras x ON x.company_id = eh.company_id AND x.id = eh.extra_id
            WHERE eh.booking_id = NEW.id LOOP
    gone := false;
    BEGIN
      UPDATE public.equipment_holds
         SET period = tstzrange(NEW.pickup_at, NEW.return_at + make_interval(mins => h.turnaround_minutes), '[)')
       WHERE id = h.id;
    EXCEPTION WHEN exclusion_violation THEN
      DELETE FROM public.equipment_holds WHERE id = h.id;
      gone := true;
    END;
    -- [238] a counted extra stays reserved only when the new dates have stock for it.
    IF NOT gone AND h.unit_id IS NULL AND h.override_reason IS NULL THEN
      SELECT * INTO u FROM public.equipment_usage(NEW.company_id, h.extra_id, NEW.pickup_at, NEW.return_at);
      IF coalesce(u.limited, false) AND u.item_type = 'counted' AND coalesce(u.used, 0) > coalesce(u.stock, 0) THEN
        DELETE FROM public.equipment_holds WHERE id = h.id;
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.equipment_holds_follow_booking() FROM PUBLIC, anon, authenticated;

-- ── A3. Checklists ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.checklist_needs_live_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed'
     AND NEW.checklist_type IN ('handover', 'pickup', 'return')
     AND NEW.booking_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.bookings b
                  WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id
                    AND b.status IN ('cancelled', 'draft')) THEN
    RAISE EXCEPTION 'booking_not_active: the booking is cancelled or a draft' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.checklist_needs_live_booking() FROM PUBLIC, anon, authenticated;

-- Named to run after the other BEFORE UPDATE triggers (they may set the status).
DROP TRIGGER IF EXISTS trg_zz_checklist_needs_live_booking ON public.checklist_instances;
CREATE TRIGGER trg_zz_checklist_needs_live_booking
  BEFORE UPDATE ON public.checklist_instances
  FOR EACH ROW EXECUTE FUNCTION public.checklist_needs_live_booking();

CREATE OR REPLACE FUNCTION public.checklist_keep_completed_van()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'completed' AND NEW.status = 'completed' AND NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id THEN
    NEW.vehicle_id := OLD.vehicle_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.checklist_keep_completed_van() FROM PUBLIC, anon, authenticated;

-- Named to run before the completion-lock triggers.
DROP TRIGGER IF EXISTS trg_checklist_keep_completed_van ON public.checklist_instances;
CREATE TRIGGER trg_checklist_keep_completed_van
  BEFORE UPDATE OF vehicle_id ON public.checklist_instances
  FOR EACH ROW EXECUTE FUNCTION public.checklist_keep_completed_van();

-- ── A4. No active booking on a sold or archived van ─────────────────────────
CREATE OR REPLACE FUNCTION public.bookings_vehicle_active()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('confirmed', 'on_rent') AND NEW.vehicle_id IS NOT NULL
     AND (OLD.status IN ('cancelled', 'draft') OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id)
     AND NOT EXISTS (SELECT 1 FROM public.vehicles v
                      WHERE v.id = NEW.vehicle_id AND v.company_id = NEW.company_id AND v.lifecycle_status = 'active') THEN
    RAISE EXCEPTION 'vehicle_inactive: the van is sold or archived' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_vehicle_active() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_vehicle_active ON public.bookings;
CREATE TRIGGER trg_bookings_vehicle_active
  BEFORE UPDATE OF status, vehicle_id ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_vehicle_active();

-- ── B1. Vouchers come back on cancel / special arrangement ──────────────────
-- Live definition from 161_booking_payments.sql; changed: the voucher release.
CREATE OR REPLACE FUNCTION public.cancel_booking_payments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.booking_payments SET status = 'cancelled', cancelled_at = now()
   WHERE booking_id = NEW.id AND company_id = NEW.company_id
     AND status = 'requested' AND paid_amount = 0;
  -- [238] a voucher used on it is given back (as release_voucher_payment), unless invoiced.
  UPDATE public.booking_payments SET status = 'cancelled', cancelled_at = now(), invoice_status = 'none'
   WHERE booking_id = NEW.id AND company_id = NEW.company_id
     AND kind = 'voucher' AND status <> 'cancelled' AND invoice_status <> 'sent';
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_booking_payments() FROM PUBLIC, anon, authenticated;

-- Live definition from 237_bookings_stay_in_step.sql; changed: the voucher release.
CREATE OR REPLACE FUNCTION public.bookings_free_stay_cancel_payments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.free_stay AND NOT coalesce(OLD.free_stay, false) THEN
    UPDATE public.booking_payments p
       SET status = 'cancelled', cancelled_at = now()
     WHERE p.booking_id = NEW.id AND p.company_id = NEW.company_id
       AND p.status = 'requested' AND p.paid_amount = 0
       AND (p.kind <> 'deposit' OR NOT coalesce(NEW.free_stay_deposit, false));
    -- [238] a voucher used on it is given back, unless invoiced.
    UPDATE public.booking_payments p
       SET status = 'cancelled', cancelled_at = now(), invoice_status = 'none'
     WHERE p.booking_id = NEW.id AND p.company_id = NEW.company_id
       AND p.kind = 'voucher' AND p.status <> 'cancelled' AND p.invoice_status <> 'sent';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_free_stay_cancel_payments() FROM PUBLIC, anon, authenticated;

-- ── B3. Un-cancel within the discount code's limit ──────────────────────────
-- Live definition from 237_bookings_stay_in_step.sql; changed: the limit check.
CREATE OR REPLACE FUNCTION public.bookings_uncancel_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'cancelled'::booking_status AND NEW.status NOT IN ('cancelled', 'draft') THEN
    UPDATE public.booking_requests r
       SET status = 'confirmed'
     WHERE r.booking_id = NEW.id
       AND r.company_id = NEW.company_id
       AND r.status = 'cancelled'
       -- [238] not when its discount code was used up while it was cancelled.
       AND NOT EXISTS (SELECT 1 FROM public.discounts d
                        WHERE d.id = r.discount_id AND d.company_id = r.company_id
                          AND d.max_uses IS NOT NULL AND public.discount_uses(d.id, r.id) >= d.max_uses);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_uncancel_request() FROM PUBLIC, anon, authenticated;

-- ── B4. Currency stays while money is open in it ────────────────────────────
CREATE OR REPLACE FUNCTION public.company_currency_locked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(NEW.booking_currency, 'EUR') IS DISTINCT FROM coalesce(OLD.booking_currency, 'EUR')
     AND (EXISTS (SELECT 1 FROM public.booking_payments p
                   WHERE p.company_id = NEW.id AND p.status IN ('requested', 'partly_paid'))
          OR EXISTS (SELECT 1 FROM public.vouchers v
                      WHERE v.company_id = NEW.id AND v.status IN ('pending_payment', 'active')
                        AND v.currency = coalesce(OLD.booking_currency, 'EUR'))) THEN
    RAISE EXCEPTION 'currency_locked: open payment requests or vouchers use the current currency' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.company_currency_locked() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_company_currency_locked ON public.company_settings;
CREATE TRIGGER trg_company_currency_locked
  BEFORE UPDATE OF booking_currency ON public.company_settings
  FOR EACH ROW EXECUTE FUNCTION public.company_currency_locked();

-- ── C1. Reminders follow a moved booking ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bookings_requeue_reminders()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.push_outbox o
   WHERE o.company_id = NEW.company_id
     AND o.payload ->> 'booking_id' = NEW.id::text
     AND o.notification_type IN ('handover_tomorrow', 'return_today', 'overdue_return', 'missed_handover', 'balance_due')
     AND o.status <> 'sending';
  DELETE FROM public.guest_push_outbox g
   WHERE g.booking_id = NEW.id AND g.company_id = NEW.company_id
     AND g.status = 'queued';
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_requeue_reminders() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_requeue_reminders ON public.bookings;
CREATE TRIGGER trg_bookings_requeue_reminders
  AFTER UPDATE OF pickup_at, return_at, vehicle_id ON public.bookings
  FOR EACH ROW
  WHEN (OLD.pickup_at IS DISTINCT FROM NEW.pickup_at OR OLD.return_at IS DISTINCT FROM NEW.return_at
        OR OLD.vehicle_id IS DISTINCT FROM NEW.vehicle_id)
  EXECUTE FUNCTION public.bookings_requeue_reminders();

-- ── C2. WhatsApp ticks follow the day ───────────────────────────────────────
-- Live definition from 237_bookings_stay_in_step.sql; changed: the WhatsApp ticks.
CREATE OR REPLACE FUNCTION public.bookings_reset_pickup_reminder()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER -- company_tz is not callable by staff roles
SET search_path = public
AS $$
BEGIN
  IF (NEW.pickup_at AT TIME ZONE public.company_tz(NEW.company_id))::date
     IS DISTINCT FROM (OLD.pickup_at AT TIME ZONE public.company_tz(OLD.company_id))::date THEN
    NEW.pickup_reminder_sent_at := NULL;
    NEW.prearrival_whatsapp_sent := NULL; -- [238]
  END IF;
  IF (NEW.return_at AT TIME ZONE public.company_tz(NEW.company_id))::date
     IS DISTINCT FROM (OLD.return_at AT TIME ZONE public.company_tz(OLD.company_id))::date THEN
    NEW.return_whatsapp_sent := NULL; -- [238]
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_reset_pickup_reminder() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_reset_pickup_reminder ON public.bookings;
CREATE TRIGGER trg_bookings_reset_pickup_reminder
  BEFORE UPDATE OF pickup_at, return_at ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_reset_pickup_reminder();

-- ── E3. Draft contracts follow the booking ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.bookings_clear_draft_contracts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.contracts c
     SET field_values = '{}'::jsonb, updated_at = now()
   WHERE c.booking_id = NEW.id AND c.company_id = NEW.company_id
     AND c.status = 'draft' AND c.field_values IS DISTINCT FROM '{}'::jsonb;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_clear_draft_contracts() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_clear_draft_contracts ON public.bookings;
CREATE TRIGGER trg_bookings_clear_draft_contracts
  AFTER UPDATE OF pickup_at, return_at, vehicle_id, pickup_location_id, return_location_id, one_way_fee ON public.bookings
  FOR EACH ROW
  WHEN (OLD.pickup_at IS DISTINCT FROM NEW.pickup_at OR OLD.return_at IS DISTINCT FROM NEW.return_at
        OR OLD.vehicle_id IS DISTINCT FROM NEW.vehicle_id
        OR OLD.pickup_location_id IS DISTINCT FROM NEW.pickup_location_id
        OR OLD.return_location_id IS DISTINCT FROM NEW.return_location_id
        OR OLD.one_way_fee IS DISTINCT FROM NEW.one_way_fee)
  EXECUTE FUNCTION public.bookings_clear_draft_contracts();

COMMIT;
