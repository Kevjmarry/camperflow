-- 249: staff step plans, part B (Kevin 2027-01-01).
--
-- Everything here is ADDED: no existing function, policy or column is replaced, so the rollback
-- only drops what this file creates.
--
--   1. Van problems: resolve_issue(id, note) and reopen_issue(id), a fix note, and a guard:
--      only the person on the problem, a mechanic or a manager marks it fixed; only a manager
--      reopens it. (Before: any staff member could set resolved.)
--   2. Time off: the person is told when it is approved or declined; managers are told when
--      someone cancels time off that was already approved; the "time off request" push opens
--      the Team page, where the approvals are.
--   3. Pay: the person is told when a payment to them is recorded.
--   4. ask_manager(booking, reason): handover staff who are stuck (a driver needs approval, no
--      contract template) tell the managers with one tap.
--   5. keep_deposit(payment): a manager closes a deposit that is kept in full (update_payment
--      refuses a refund of 0, so such a deposit could never be closed).
--
-- Every function checks the caller's company inside. Nothing is granted to anon.

BEGIN;

-- ── 0. Push types ────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('time_off_decided',   true, ARRAY['cleaning','mechanical'], 240),
  ('time_off_cancelled', true, ARRAY['admins','managers'],     245),
  ('pay_recorded',       true, ARRAY['cleaning','mechanical'], 250),
  ('manager_needed',     true, ARRAY['admins','managers'],     255)
ON CONFLICT (key) DO NOTHING;

-- ── 1. Van problems: fixed by the right people, with a note ──────────────────
ALTER TABLE public.vehicle_issues ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
ALTER TABLE public.vehicle_issues ADD COLUMN IF NOT EXISTS fix_note text;
ALTER TABLE public.vehicle_issues DROP CONSTRAINT IF EXISTS vehicle_issues_fix_note_len;
ALTER TABLE public.vehicle_issues ADD CONSTRAINT vehicle_issues_fix_note_len CHECK (fix_note IS NULL OR char_length(fix_note) <= 500);

-- May the caller mark this problem fixed (p_reopen false) or reopen it (p_reopen true)?
CREATE OR REPLACE FUNCTION public.issue_resolve_allowed(p_company_id uuid, p_owner uuid, p_reopen boolean)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.staff_profiles sp
     WHERE sp.auth_user_id = auth.uid() AND sp.active IS TRUE AND sp.company_id = p_company_id
       AND (sp.role = 'admin' OR sp.can_manage = true
            OR (NOT p_reopen AND (sp.can_mechanical = true OR sp.profile_id = p_owner)))
  )
$$;
REVOKE ALL ON FUNCTION public.issue_resolve_allowed(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- Guard: "resolved" changes only for the people above. The SQL editor and the server (no signed-in
-- user) pass, as in the 245 owner guard.
CREATE OR REPLACE FUNCTION public.vehicle_issues_resolve_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.resolved IS DISTINCT FROM OLD.resolved
     AND NOT public.issue_resolve_allowed(OLD.company_id, OLD.assigned_profile_id, NEW.resolved IS NOT TRUE) THEN
    RAISE EXCEPTION 'not_allowed_to_resolve' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.vehicle_issues_resolve_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_vehicle_issues_resolve_guard ON public.vehicle_issues;
CREATE TRIGGER trg_vehicle_issues_resolve_guard
  BEFORE UPDATE OF resolved ON public.vehicle_issues
  FOR EACH ROW EXECUTE FUNCTION public.vehicle_issues_resolve_guard();

CREATE OR REPLACE FUNCTION public.resolve_issue(p_issue_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_note    text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_row     public.vehicle_issues%ROWTYPE;
BEGIN
  IF v_company IS NULL THEN
    RETURN jsonb_build_object('error', 'not_staff');
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RETURN jsonb_build_object('error', 'note_too_long');
  END IF;
  SELECT * INTO v_row FROM public.vehicle_issues WHERE id = p_issue_id AND company_id = v_company FOR UPDATE;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_row.resolved THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
  END IF;
  IF NOT public.issue_resolve_allowed(v_company, v_row.assigned_profile_id, false) THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  UPDATE public.vehicle_issues
     SET resolved = true, resolved_at = now(), fix_note = v_note
   WHERE id = v_row.id AND company_id = v_company;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.resolve_issue(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_issue(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reopen_issue(p_issue_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_n       integer;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  UPDATE public.vehicle_issues
     SET resolved = false, resolved_at = NULL
   WHERE id = p_issue_id AND company_id = v_company AND resolved = true;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.reopen_issue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_issue(uuid) TO authenticated;

-- ── 2. Time off: tell the person the answer, tell managers about a cancelled approval ──
CREATE OR REPLACE FUNCTION public.push_on_time_off_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name text;
  v_sent integer := 0;
BEGIN
  BEGIN
    IF OLD.status = 'pending' AND NEW.status IN ('approved', 'declined') THEN
      v_sent := public.push_enqueue_profile(
        NEW.company_id, NEW.profile_id, 'time_off_decided', 'time_off_decided:' || NEW.id,
        jsonb_build_object('pickup_date', NEW.start_date, 'return_date', NEW.end_date,
                           'approved', NEW.status = 'approved', 'path', '/staff/time-off'));
    ELSIF OLD.status = 'approved' AND NEW.status = 'cancelled'
          AND EXISTS (SELECT 1 FROM public.staff_profiles sp
                       WHERE sp.profile_id = NEW.profile_id AND sp.company_id = NEW.company_id AND sp.auth_user_id = auth.uid()) THEN
      -- Cancelled by the person themselves (a manager who cancels it already knows).
      SELECT COALESCE(NULLIF(btrim(sp.name), ''), sp.email) INTO v_name
        FROM public.staff_profiles sp WHERE sp.profile_id = NEW.profile_id AND sp.company_id = NEW.company_id;
      v_sent := public.push_enqueue(
        NEW.company_id, 'time_off_cancelled', 'time_off_cancelled:' || NEW.id,
        jsonb_build_object('guest_name', v_name, 'pickup_date', NEW.start_date, 'return_date', NEW.end_date, 'path', '/staff/team'),
        NULL, NEW.profile_id);
    END IF;
    IF v_sent > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_time_off_change failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_time_off_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_time_off_change ON public.staff_unavailability;
CREATE TRIGGER trg_push_on_time_off_change
  AFTER UPDATE OF status ON public.staff_unavailability
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.push_on_time_off_change();

-- The "time off request" push opens the Team page (the approvals moved there; the push still
-- pointed at My jobs). Done on the queue so request_time_off itself stays untouched.
CREATE OR REPLACE FUNCTION public.push_outbox_time_off_path()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF jsonb_typeof(NEW.payload) = 'object' AND NEW.payload->>'path' = '/staff/availability' THEN
    NEW.payload := jsonb_set(NEW.payload, '{path}', '"/staff/team"'::jsonb);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.push_outbox_time_off_path() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_outbox_time_off_path ON public.push_outbox;
CREATE TRIGGER trg_push_outbox_time_off_path
  BEFORE INSERT ON public.push_outbox
  FOR EACH ROW WHEN (NEW.notification_type = 'staff_time_off')
  EXECUTE FUNCTION public.push_outbox_time_off_path();

-- ── 3. Pay: tell the person when a payment to them is recorded ───────────────
CREATE OR REPLACE FUNCTION public.push_on_staff_payout()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    IF public.push_enqueue_profile(
         NEW.company_id, NEW.profile_id, 'pay_recorded', 'pay_recorded:' || NEW.id,
         jsonb_build_object('amount', NEW.amount, 'expiry_date', NEW.paid_on, 'path', '/staff/pay',
                            'currency', (SELECT cs.booking_currency FROM public.company_settings cs WHERE cs.id = NEW.company_id))) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_staff_payout failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_staff_payout() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_staff_payout ON public.staff_payouts;
CREATE TRIGGER trg_push_on_staff_payout
  AFTER INSERT ON public.staff_payouts
  FOR EACH ROW EXECUTE FUNCTION public.push_on_staff_payout();

-- ── 4. ask_manager(): handover staff who are stuck tell the managers ─────────
CREATE OR REPLACE FUNCTION public.ask_manager(p_booking_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me     public.staff_profiles%ROWTYPE;
  v_number text;
  v_sent   integer := 0;
BEGIN
  SELECT * INTO v_me FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active LIMIT 1;
  IF v_me.profile_id IS NULL OR NOT public.current_staff_sees_guests() THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('driver', 'contract') THEN
    RETURN jsonb_build_object('error', 'bad_reason');
  END IF;
  SELECT b.booking_number INTO v_number FROM public.bookings b
   WHERE b.id = p_booking_id AND b.company_id = v_me.company_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  BEGIN
    -- One push per booking, reason and day: tapping again does not send it again.
    v_sent := public.push_enqueue(
      v_me.company_id, 'manager_needed', 'manager_needed:' || p_booking_id || ':' || p_reason || ':' || current_date,
      jsonb_build_object('guest_name', COALESCE(NULLIF(btrim(v_me.name), ''), v_me.email),
                         'booking_number', v_number, 'reason', p_reason,
                         'path', '/staff/bookings/' || p_booking_id),
      NULL, v_me.profile_id);
    IF v_sent > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ask_manager push failed: %', SQLERRM;
  END;
  RETURN jsonb_build_object('ok', true, 'sent', v_sent);
END;
$$;
REVOKE ALL ON FUNCTION public.ask_manager(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ask_manager(uuid, text) TO authenticated;

-- ── 5. keep_deposit(): a manager closes a deposit that is kept in full ────────
CREATE OR REPLACE FUNCTION public.keep_deposit(p_payment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_n       integer;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RETURN jsonb_build_object('error', 'not_allowed');
  END IF;
  UPDATE public.booking_payments
     SET refund_status = 'refunded', refunded_at = now(), refunded_amount = 0
   WHERE id = p_payment_id AND company_id = v_company
     AND kind = 'deposit' AND paid_amount > 0 AND status <> 'cancelled'
     AND refund_status IS DISTINCT FROM 'refunded';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('error', 'not_a_held_deposit');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.keep_deposit(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.keep_deposit(uuid) TO authenticated;

COMMIT;
