-- Rollback for migration 111: back to the live state of 2026-12-05.
-- Add-on rows created by the trigger for companies made after 111 stay (they are ordinary rows);
-- their trial end dates are dropped with the column, so trials become permanent add-ons.

BEGIN;

DROP TRIGGER IF EXISTS companies_seed_addons ON public.companies;
DROP FUNCTION IF EXISTS public.seed_new_company_addons();

-- company_has_addon as defined in 101.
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
  )
$$;

REVOKE ALL ON FUNCTION public.company_has_addon(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_has_addon(uuid, text) TO authenticated;

ALTER TABLE public.company_addons DROP COLUMN IF EXISTS trial_ends_at;

-- Live read policy before 111 (from pg_policies, 2026-12-05).
DROP POLICY IF EXISTS company_addons_staff_select ON public.company_addons;
CREATE POLICY "Staff can read company addons" ON public.company_addons
  FOR SELECT
  USING (company_id IN (SELECT staff_profiles.company_id FROM public.staff_profiles WHERE staff_profiles.user_id = auth.uid()));

COMMIT;
