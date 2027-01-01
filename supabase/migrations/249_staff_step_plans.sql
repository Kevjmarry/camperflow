-- 249: staff step plans, part B (Kevin 2027-01-01).
--
-- Everything here is ADDED: no existing function, policy or column is replaced, so the rollback
-- only drops what this file creates. Nothing in the live app calls the new functions yet.
--
--   1. Van problems: resolve_issue(id, note) and reopen_issue(id), a fix note, and a guard:
--      only the person on the problem, a mechanic or a manager marks it fixed; only a manager
--      reopens it. (Before: any staff member could set resolved.)
--   2. ask_manager(booking, reason): handover staff who are stuck (a driver needs approval, no
--      contract template) tell the managers with one tap.
--   3. keep_deposit(payment): a manager closes a deposit that is kept in full (update_payment
--      refuses a refund of 0, so such a deposit could never be closed).
--
-- The time off and pay pushes are in 250: they go live together with the app that has their texts.
-- Every function checks the caller's company inside. Nothing is granted to anon.
-- Live check 2027-01-01: vehicle_issues has company_id, resolved_at and resolved_by, and the live
-- trigger trg_vehicle_issues_set_resolution_fields stamps the last two; 249 leaves them to it.

BEGIN;

-- ── 0. Push type ─────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('manager_needed', true, ARRAY['admins','managers'], 255)
ON CONFLICT (key) DO NOTHING;

-- ── 1. Van problems: fixed by the right people, with a note ──────────────────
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
DECLARE
  v_company uuid;
BEGIN
  IF auth.uid() IS NULL OR pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.resolved IS DISTINCT FROM OLD.resolved THEN
    -- The problem's own company, or its van's when an old row has none.
    v_company := COALESCE(OLD.company_id, (SELECT v.company_id FROM public.vehicles v WHERE v.id = OLD.vehicle_id));
    IF NOT public.issue_resolve_allowed(v_company, OLD.assigned_profile_id, NEW.resolved IS NOT TRUE) THEN
      RAISE EXCEPTION 'not_allowed_to_resolve' USING ERRCODE = '42501';
    END IF;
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
  SELECT vi.* INTO v_row FROM public.vehicle_issues vi WHERE vi.id = p_issue_id AND COALESCE(vi.company_id, (SELECT v.company_id FROM public.vehicles v WHERE v.id = vi.vehicle_id)) = v_company FOR UPDATE OF vi;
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
     SET resolved = true, fix_note = v_note
   WHERE id = v_row.id;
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
  UPDATE public.vehicle_issues vi
     SET resolved = false
   WHERE vi.id = p_issue_id AND COALESCE(vi.company_id, (SELECT v.company_id FROM public.vehicles v WHERE v.id = vi.vehicle_id)) = v_company AND vi.resolved = true;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.reopen_issue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_issue(uuid) TO authenticated;

-- ── 2. ask_manager(): handover staff who are stuck tell the managers ─────────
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
   WHERE b.id = p_booking_id AND b.company_id = v_me.company_id AND b.status IN ('confirmed', 'on_rent');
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

-- ── 3. keep_deposit(): a manager closes a deposit that is kept in full ────────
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
