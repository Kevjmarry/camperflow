-- Migration 111: add-on access fix, free add-ons and trials for new companies
--
-- 1. Bug fix. The live read policy on company_addons ("Staff can read company addons", created
--    outside the migrations) matches staff_profiles.user_id = auth.uid(). Sign-up, invites and many
--    existing profiles only fill auth_user_id (pre-check 2026-12-05: Epic Vans 8, Alpine 6 profiles
--    without user_id), so those users saw no add-ons and company_has_addon() returned false for
--    them. Replaced by a policy on current_staff_company_id() (auth_user_id), like 094 and later.
--    The pre-check found no other policy or function that uses only user_id.
-- 2. company_addons.trial_ends_at: an add-on with an end date counts as active only until then.
--    company_has_addon() checks it, so a trial switches itself off (no scheduled job).
-- 3. New companies (trigger on companies): availability_widget and review_funnel on for free;
--    online_booking and digital_contracts on as a 14-day trial (decided by Kevin 2026-12-05).
--    Existing companies keep their add-ons unchanged.
--
-- Rollback: supabase/rollback/111_rollback.sql

BEGIN;

-- ── 1. Read policy ───────────────────────────────────────────────────────────

DROP POLICY IF EXISTS "Staff can read company addons" ON public.company_addons;

CREATE POLICY company_addons_staff_select ON public.company_addons
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 2. Trials ────────────────────────────────────────────────────────────────

ALTER TABLE public.company_addons ADD COLUMN trial_ends_at timestamptz;

-- Live definition from 101, plus the trial condition.
CREATE OR REPLACE FUNCTION public.company_has_addon(p_company_id uuid, p_addon_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.company_addons a
    WHERE a.company_id = p_company_id AND a.addon_key = p_addon_key AND a.enabled
      AND (a.trial_ends_at IS NULL OR a.trial_ends_at > now())
  )
$$;

REVOKE ALL ON FUNCTION public.company_has_addon(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_has_addon(uuid, text) TO authenticated;

-- ── 3. Add-ons for new companies ─────────────────────────────────────────────

CREATE FUNCTION public.seed_new_company_addons()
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
    (NEW.id, 'online_booking',      true, false, now(), now() + interval '14 days'),
    (NEW.id, 'digital_contracts',   true, false, now(), now() + interval '14 days')
  ON CONFLICT (company_id, addon_key) DO NOTHING;
  RETURN NEW;
END $$;

-- Only the trigger runs it.
REVOKE ALL ON FUNCTION public.seed_new_company_addons() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER companies_seed_addons
  AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.seed_new_company_addons();

COMMIT;
