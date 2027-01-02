-- 250: staff step plans, pushes (Kevin 2027-01-01). Apply only when the app with the push texts
-- and the Time off / My pay / Team pages is live (PR B): until then these pushes would arrive blank.
--
-- Everything here is ADDED (triggers and three push types); no existing function is replaced.
--   1. Time off: the person is told when a manager approves or declines; managers are told when
--      someone cancels time off a manager had approved; the "time off request" push opens Team.
--   2. Pay: the person is told when a payment to them is recorded.

BEGIN;

-- ── 0. Push types ────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('time_off_decided',   true, ARRAY['cleaning','mechanical'], 240),
  ('time_off_cancelled', true, ARRAY['admins','managers'],     245),
  ('pay_recorded',       true, ARRAY['cleaning','mechanical'], 250)
ON CONFLICT (key) DO NOTHING;

-- ── 1. Time off: tell the person the answer, tell managers about a cancelled approval ──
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
    -- Not for a manager who answers their own request.
    IF OLD.status = 'pending' AND NEW.status IN ('approved', 'declined') AND NEW.decided_by IS DISTINCT FROM NEW.profile_id THEN
      v_sent := public.push_enqueue_profile(
        NEW.company_id, NEW.profile_id, 'time_off_decided', 'time_off_decided:' || NEW.id,
        jsonb_build_object('pickup_date', NEW.start_date, 'return_date', NEW.end_date,
                           'approved', NEW.status = 'approved', 'path', '/staff/time-off'));
    ELSIF OLD.status = 'approved' AND NEW.status = 'cancelled' AND OLD.decided_by IS NOT NULL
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

-- ── 2. Pay: tell the person when a payment to them is recorded ───────────────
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

COMMIT;
