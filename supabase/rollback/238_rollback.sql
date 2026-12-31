-- Rollback of 238_booking_edge_cases.sql: the definitions live before 238.
-- Not undone: vouchers given back and reminders re-queued while 238 was live; instant requests
-- with instant_issue 'vehicle_inactive' are set to 'dates_taken' (both mean: paid, staff refund).
-- The EXECUTE grant of reserve_booking_equipment to service_role is left (harmless).

BEGIN;

-- Text patches back (only where the [238] change is there).
DO $do$
DECLARE
  item record;
  fn   oid;
  def  text;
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
    IF fn IS NULL THEN CONTINUE; END IF;
    def := pg_get_functiondef(fn);
    IF position(item.repl IN def) = 0 THEN CONTINUE; END IF;
    EXECUTE replace(def, item.repl, item.anchor);
  END LOOP;
END
$do$;

UPDATE public.booking_requests SET instant_issue = 'dates_taken' WHERE instant_issue = 'vehicle_inactive';
ALTER TABLE public.booking_requests DROP CONSTRAINT IF EXISTS booking_requests_instant_issue_check;
ALTER TABLE public.booking_requests ADD CONSTRAINT booking_requests_instant_issue_check
  CHECK (instant_issue IS NULL OR instant_issue IN ('dates_taken', 'not_pending', 'blocked_client', 'currency'));

DROP TRIGGER IF EXISTS trg_zz_checklist_needs_live_booking ON public.checklist_instances;
DROP FUNCTION IF EXISTS public.checklist_needs_live_booking();
DROP TRIGGER IF EXISTS trg_checklist_keep_completed_van ON public.checklist_instances;
DROP FUNCTION IF EXISTS public.checklist_keep_completed_van();
DROP TRIGGER IF EXISTS trg_bookings_vehicle_active ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_vehicle_active();
DROP TRIGGER IF EXISTS trg_company_currency_locked ON public.company_settings;
DROP FUNCTION IF EXISTS public.company_currency_locked();
DROP TRIGGER IF EXISTS trg_bookings_requeue_reminders ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_requeue_reminders();
DROP TRIGGER IF EXISTS trg_bookings_clear_draft_contracts ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_clear_draft_contracts();

-- From 116_extras_stock.sql
CREATE OR REPLACE FUNCTION public.equipment_holds_follow_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  h record;
BEGIN
  IF NEW.pickup_at IS NULL OR NEW.return_at IS NULL OR NEW.return_at <= NEW.pickup_at THEN
    DELETE FROM public.equipment_holds WHERE booking_id = NEW.id;
    RETURN NULL;
  END IF;
  FOR h IN SELECT eh.id, x.turnaround_minutes FROM public.equipment_holds eh
             JOIN public.extras x ON x.company_id = eh.company_id AND x.id = eh.extra_id
            WHERE eh.booking_id = NEW.id LOOP
    BEGIN
      UPDATE public.equipment_holds
         SET period = tstzrange(NEW.pickup_at, NEW.return_at + make_interval(mins => h.turnaround_minutes), '[)')
       WHERE id = h.id;
    EXCEPTION WHEN exclusion_violation THEN
      DELETE FROM public.equipment_holds WHERE id = h.id;
    END;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.equipment_holds_follow_booking() FROM PUBLIC, anon, authenticated;

-- From 161_booking_payments.sql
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
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_booking_payments() FROM PUBLIC, anon, authenticated;

-- From 237_bookings_stay_in_step.sql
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
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_free_stay_cancel_payments() FROM PUBLIC, anon, authenticated;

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
       AND r.status = 'cancelled';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_uncancel_request() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.bookings_reset_pickup_reminder()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER -- company_tz is not callable by staff roles
SET search_path = public
AS $$
BEGIN
  IF NEW.pickup_reminder_sent_at IS NOT NULL
     AND (NEW.pickup_at AT TIME ZONE public.company_tz(NEW.company_id))::date
         IS DISTINCT FROM (OLD.pickup_at AT TIME ZONE public.company_tz(OLD.company_id))::date THEN
    NEW.pickup_reminder_sent_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_reset_pickup_reminder() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bookings_reset_pickup_reminder ON public.bookings;
CREATE TRIGGER trg_bookings_reset_pickup_reminder
  BEFORE UPDATE OF pickup_at ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_reset_pickup_reminder();

COMMIT;
