-- 246: one stored staff name + "Can do handovers" tick (Kevin 2027-01-01, Cowork staff plan step 9).
--
-- 1. staff_profiles.can_handover (default true, so nobody loses anything today). Staff without it no
--    longer see handover and return rows on Operations. Admins and managers always see them.
--    Only a manager of the same company may change it (added to the 115/232/239 lock guard).
-- 2. One name: the Team list read `name`, the profile page first_name + last_name, and the two could
--    differ (Cowork 2027-01-01: "John Doe" on one page, another name on the other). A trigger now keeps
--    them in step, the same rule as customers (216): first/last changed -> name = "first last";
--    only name changed -> first/last split from it (split_person_name, 216).
-- 3. Backfill: where first/last do not match name, `name` wins (it is what jobs, pay, push messages
--    and the Team list show today) and first/last are split from it. Rows already in step are untouched.
--
-- No policy changes. Rollback: supabase/rollback/246_rollback.sql

BEGIN;

-- ── 1. Handover tick ─────────────────────────────────────────────────────────
ALTER TABLE public.staff_profiles
  ADD COLUMN IF NOT EXISTS can_handover boolean NOT NULL DEFAULT true;

-- staff_profiles_lock_guard: live definition from 239, plus can_handover in the manager-only list.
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
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND NOT (coalesce(public.current_user_can_manage_staff(), false)
              AND OLD.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change roles, permissions or active status' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

-- ── 2. Backfill names (before the trigger, so the rule below is the only one applied) ──
UPDATE public.staff_profiles p
   SET first_name = s.first_name, last_name = s.last_name
  FROM (SELECT profile_id, (public.split_person_name(name)).* FROM public.staff_profiles) s
 WHERE s.profile_id = p.profile_id
   AND nullif(btrim(p.name), '') IS NOT NULL
   AND btrim(p.name) IS DISTINCT FROM nullif(concat_ws(' ', nullif(btrim(p.first_name), ''), nullif(btrim(p.last_name), '')), '');

-- ── 3. Keep them in step ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.staff_profiles_sync_names()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first text := nullif(btrim(coalesce(NEW.first_name, '')), '');
  v_last  text := nullif(btrim(coalesce(NEW.last_name, '')), '');
  v_split record;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.first_name IS NOT DISTINCT FROM OLD.first_name AND NEW.last_name IS NOT DISTINCT FROM OLD.last_name
     AND NEW.name IS NOT DISTINCT FROM OLD.name THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND (v_first IS NOT NULL OR v_last IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW.first_name IS DISTINCT FROM OLD.first_name OR NEW.last_name IS DISTINCT FROM OLD.last_name)) THEN
    NEW.first_name := v_first;
    NEW.last_name := v_last;
    -- name is NOT NULL: both parts cleared keeps the old name.
    IF v_first IS NOT NULL OR v_last IS NOT NULL THEN
      NEW.name := concat_ws(' ', v_first, v_last);
    END IF;
  ELSIF nullif(btrim(coalesce(NEW.name, '')), '') IS NOT NULL THEN
    v_split := public.split_person_name(NEW.name);
    NEW.first_name := v_split.first_name;
    NEW.last_name := v_split.last_name;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.staff_profiles_sync_names() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_staff_profiles_sync_names ON public.staff_profiles;
CREATE TRIGGER trg_staff_profiles_sync_names
  BEFORE INSERT OR UPDATE OF name, first_name, last_name ON public.staff_profiles
  FOR EACH ROW EXECUTE FUNCTION public.staff_profiles_sync_names();

COMMIT;
