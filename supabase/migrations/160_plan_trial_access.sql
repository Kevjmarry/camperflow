-- Migration 160: 30-day trial, access state and limits after the trial (plans & add-ons, PR A).
-- Decided by Kevin 2026-12-11:
--   * New companies get 30 days of everything (plan features and both paid add-ons; was 14 days
--     for the add-ons, 111).
--   * After the trial: 7 days' grace with a banner, then "limited": the company can still log in,
--     see and export everything and finish trips under way, but cannot add bookings, vans or
--     staff until it chooses a plan. Paid add-ons switch off at the end of the trial (111).
--   * A company that pays (Stripe: active or trialing) or is marked billing_exempt (demo and
--     internal companies) is never limited. A failed payment (past_due) is not limited either
--     while Stripe retries; the app shows a banner.
-- New billing columns are not in the staff UPDATE column list (085), so staff cannot change them.
-- Reminders: push to managers 7 days and 1 day before the trial ends and when grace starts
-- (DB-timed, run by run_push_notifications; no service-role key).
-- Rollback: supabase/rollback/160_rollback.sql

BEGIN;

-- ── 1. Columns ───────────────────────────────────────────────────────────────
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS trial_ends_at  timestamptz,
  ADD COLUMN IF NOT EXISTS billing_exempt boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.companies.trial_ends_at IS
  'End of the free trial (160). Grace of 7 days follows, then the company is limited unless it pays.';
COMMENT ON COLUMN public.companies.billing_exempt IS
  'Never limited by billing (demo and internal companies) (160). Set by CamperFlow only.';

-- Demo companies: never limited.
UPDATE public.companies SET billing_exempt = true
 WHERE id IN ('aa8c5a35-8c06-4dee-8c13-7b3523f549d2', 'e2eb0000-0000-4000-8000-00000000000b');

-- Any other company that does not pay yet starts a fresh 30-day trial now.
UPDATE public.companies
   SET trial_ends_at = now() + interval '30 days'
 WHERE NOT billing_exempt
   AND trial_ends_at IS NULL
   AND subscription_status NOT IN ('active', 'trialing');

-- ── 2. New companies: trial dates ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_new_company_trial()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.trial_ends_at IS NULL THEN
    NEW.trial_ends_at := now() + interval '30 days';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.set_new_company_trial() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS companies_set_trial ON public.companies;
CREATE TRIGGER companies_set_trial
  BEFORE INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.set_new_company_trial();

-- Live definition from 111; the paid add-ons' trial now ends with the company trial (30 days).
CREATE OR REPLACE FUNCTION public.seed_new_company_addons()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.company_addons (company_id, addon_key, enabled, included_in_plan, activated_at, trial_ends_at)
  VALUES
    (NEW.id, 'availability_widget', true, true,  now(), NULL),
    (NEW.id, 'review_funnel',       true, true,  now(), NULL),
    (NEW.id, 'online_booking',      true, false, now(), COALESCE(NEW.trial_ends_at, now() + interval '30 days')),
    (NEW.id, 'digital_contracts',   true, false, now(), COALESCE(NEW.trial_ends_at, now() + interval '30 days'))
  ON CONFLICT (company_id, addon_key) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.seed_new_company_addons() FROM PUBLIC, anon, authenticated;

-- ── 3. Access state ──────────────────────────────────────────────────────────
-- Pure rule, so it can be tested with any dates: active | past_due | trial | grace | limited.
CREATE OR REPLACE FUNCTION public.billing_state_for(
  p_status text, p_trial_ends_at timestamptz, p_exempt boolean, p_now timestamptz
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN coalesce(p_exempt, false) OR p_status IN ('active', 'trialing') THEN 'active'
    WHEN p_status = 'past_due' THEN 'past_due'
    WHEN p_trial_ends_at IS NOT NULL AND p_trial_ends_at > p_now THEN 'trial'
    WHEN p_trial_ends_at IS NOT NULL AND p_trial_ends_at + interval '7 days' > p_now THEN 'grace'
    ELSE 'limited'
  END
$$;
REVOKE ALL ON FUNCTION public.billing_state_for(text, timestamptz, boolean, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.billing_state_for(text, timestamptz, boolean, timestamptz) TO authenticated;

-- Internal: a company's state now (used by the limit triggers and the reminders).
CREATE OR REPLACE FUNCTION public.company_billing_state(p_company_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((
    SELECT public.billing_state_for(c.subscription_status, c.trial_ends_at, c.billing_exempt, now())
      FROM public.companies c WHERE c.id = p_company_id
  ), 'active')
$$;
REVOKE ALL ON FUNCTION public.company_billing_state(uuid) FROM PUBLIC, anon, authenticated;

-- For the app: the signed-in staff member's own company (banner, Your plan page).
CREATE OR REPLACE FUNCTION public.my_billing_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
           'state', public.billing_state_for(c.subscription_status, c.trial_ends_at, c.billing_exempt, now()),
           'subscription_status', c.subscription_status,
           'plan', c.subscription_plan,
           'trial_ends_at', c.trial_ends_at,
           'grace_ends_at', c.trial_ends_at + interval '7 days',
           'exempt', c.billing_exempt,
           'included_vehicles', c.included_vehicles,
           'included_staff', c.included_staff)
    FROM public.companies c
   WHERE c.id = public.current_staff_company_id()
$$;
REVOKE ALL ON FUNCTION public.my_billing_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_billing_status() TO authenticated;

-- ── 4. Limits: no new bookings, vans or staff while limited ──────────────────
CREATE OR REPLACE FUNCTION public.enforce_plan_limits()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.company_id IS NOT NULL AND public.company_billing_state(NEW.company_id) = 'limited' THEN
    RAISE EXCEPTION 'plan_required: the free trial has ended; choose a plan to add %', TG_TABLE_NAME
      USING ERRCODE = 'P0001', HINT = 'plan_required';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enforce_plan_limits() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS bookings_plan_limits ON public.bookings;
CREATE TRIGGER bookings_plan_limits
  BEFORE INSERT ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_limits();

DROP TRIGGER IF EXISTS vehicles_plan_limits ON public.vehicles;
CREATE TRIGGER vehicles_plan_limits
  BEFORE INSERT ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_limits();

DROP TRIGGER IF EXISTS staff_profiles_plan_limits ON public.staff_profiles;
CREATE TRIGGER staff_profiles_plan_limits
  BEFORE INSERT ON public.staff_profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_limits();

-- ── 5. Reminders ─────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('plan_trial', true, ARRAY['admins','managers'], 160)
ON CONFLICT (key) DO NOTHING;

-- 7 days and 1 day before the trial ends, and when grace starts; at 09:00 company time.
-- The cron job calls it for all companies; staff may call it for their own company only.
CREATE OR REPLACE FUNCTION public.queue_plan_trial_pushes(p_company_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer := 0;
  r record;
  v_stage text;
BEGIN
  IF auth.uid() IS NOT NULL
     AND (p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT c.id AS company_id, c.trial_ends_at, public.company_tz(c.id) AS tz
      FROM public.companies c
     WHERE (p_company_id IS NULL OR c.id = p_company_id)
       AND c.trial_ends_at IS NOT NULL
       AND public.billing_state_for(c.subscription_status, c.trial_ends_at, c.billing_exempt, now()) IN ('trial', 'grace')
       AND c.trial_ends_at BETWEEN now() - interval '7 days' AND now() + interval '7 days'
  LOOP
    v_stage := CASE
      WHEN r.trial_ends_at <= now() THEN 'grace'
      WHEN r.trial_ends_at <= now() + interval '1 day' THEN '1d'
      ELSE '7d'
    END;
    v_total := v_total + public.push_enqueue(
      r.company_id, 'plan_trial',
      'plan_trial:' || v_stage || ':' || to_char(r.trial_ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
      jsonb_build_object('stage', v_stage, 'trial_ends_at', r.trial_ends_at,
                         'expiry_date', to_char(r.trial_ends_at AT TIME ZONE r.tz, 'YYYY-MM-DD'),
                         'path', '/staff/settings/billing'),
      GREATEST(((now() AT TIME ZONE r.tz)::date + time '09:00') AT TIME ZONE r.tz,
               public.notification_daytime_from(r.tz)));
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_plan_trial_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_plan_trial_pushes(uuid) TO authenticated;

-- The job: as in 152, plus queue_plan_trial_pushes.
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

COMMIT;
