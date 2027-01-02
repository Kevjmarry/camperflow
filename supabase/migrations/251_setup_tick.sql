-- 251: "Can edit set-up and prices" tick (Kevin 2027-01-02).
--
-- Managers all saw Set-up, Company, Pricing, Add-ons and Billing. A new per-person tick decides who
-- does: staff_profiles.can_setup (default true, so nobody loses anything today).
--   * current_staff_can_setup(): active AND (admin OR (can_manage AND can_setup)). Admins always have it.
--   * staff_profiles_lock_guard (live definition from 246): can_setup joins the manager-only list, and
--     only someone who has set-up rights may change the tick or make / unmake an admin, so a manager
--     without the tick cannot give it to themselves.
--
-- Step 1 only: the menus and pages follow the tick. The write policies of the settings tables are
-- tightened in a later migration, from the live policy list.
-- No policy changes. Rollback: supabase/rollback/251_rollback.sql

BEGIN;

ALTER TABLE public.staff_profiles
  ADD COLUMN IF NOT EXISTS can_setup boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.current_staff_can_setup()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM   public.staff_profiles
    WHERE  auth_user_id = auth.uid()
      AND  active IS TRUE
      AND  (role = 'admin' OR (can_manage = true AND can_setup = true))
  )
$$;
REVOKE ALL ON FUNCTION public.current_staff_can_setup() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_can_setup() TO authenticated;

-- staff_profiles_lock_guard: live definition from 246, plus can_setup.
CREATE OR REPLACE FUNCTION public.staff_profiles_lock_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- No signed-in user = service role, SQL editor or migrations.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  -- [232] The support switch functions move a login (SECURITY DEFINER, never 'authenticated').
  IF current_setting('cf.support_switch', true) = 'on' AND current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'The company and login of a staff profile cannot be changed' USING ERRCODE = '42501';
  END IF;

  IF (NEW.role IS DISTINCT FROM OLD.role
      OR NEW.can_manage IS DISTINCT FROM OLD.can_manage
      OR NEW.can_clean IS DISTINCT FROM OLD.can_clean
      OR NEW.can_mechanical IS DISTINCT FROM OLD.can_mechanical
      OR NEW.is_trainee IS DISTINCT FROM OLD.is_trainee /* [239] */
      OR NEW.can_handover IS DISTINCT FROM OLD.can_handover /* [246] */
      OR NEW.can_setup IS DISTINCT FROM OLD.can_setup /* [251] */
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND NOT (coalesce(public.current_user_can_manage_staff(), false)
              AND OLD.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change roles, permissions or active status' USING ERRCODE = '42501';
  END IF;

  -- [251] The set-up tick and the admin role: only from someone who has set-up rights.
  IF (NEW.can_setup IS DISTINCT FROM OLD.can_setup
      OR (NEW.role IS DISTINCT FROM OLD.role AND 'admin' IN (NEW.role, OLD.role)))
     AND NOT coalesce(public.current_staff_can_setup(), false) THEN
    RAISE EXCEPTION 'Only someone who can edit set-up can change the set-up tick or the admin role' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

COMMIT;
