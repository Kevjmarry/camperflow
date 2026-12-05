-- Migration 115: lock staff profile permissions (security fix)
--
-- Problem: the live policy staff_profiles_update_own lets any signed-in staff member update every
-- column of their own profile row, so they could make themselves admin (role / can_manage),
-- give themselves other permissions, re-activate themselves, or move their profile to another
-- company (company_id), gaining access to that company's data.
--
-- Fix: a BEFORE UPDATE trigger on staff_profiles. For signed-in users:
--   - company_id and auth_user_id can never be changed (server code that links logins uses the
--     service role, which has no signed-in user and is not affected);
--   - role, can_manage, can_clean, can_mechanical and active can only be changed by a manager of
--     the same company (current_user_can_manage_staff(), the check the existing policies use).
-- Staff can still edit their own name, phone, photo, email and notes.
-- can_override_prices is already guarded by migration 114.
--
-- No policy, column or function that exists today is changed.
-- Rollback: supabase/rollback/115_rollback.sql

BEGIN;

CREATE FUNCTION public.staff_profiles_lock_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- No signed-in user = service role, SQL editor or migrations.
  IF auth.uid() IS NULL THEN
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
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND NOT (coalesce(public.current_user_can_manage_staff(), false)
              AND OLD.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change roles, permissions or active status' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER staff_profiles_lock_guard
  BEFORE UPDATE ON public.staff_profiles
  FOR EACH ROW EXECUTE FUNCTION public.staff_profiles_lock_guard();

COMMIT;
