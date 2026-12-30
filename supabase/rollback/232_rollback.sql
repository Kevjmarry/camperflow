-- Rollback 232: Support access.
-- Sends every support login home first, then removes the job, functions, trigger, tables and
-- columns, puts staff_profiles_lock_guard back to its 115 body and takes the [232] check back out
-- of export_company_files. Support staff rows stay as ordinary inactive staff named
-- "CamperFlow support · <name>" (history keeps pointing at them); delete them by hand if wanted.

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'expire-support-access';

BEGIN;

-- Support logins back to their home rows.
DO $do$
DECLARE r record;
BEGIN
  FOR r IN SELECT auth_user_id FROM public.staff_profiles WHERE is_support AND auth_user_id IS NOT NULL LOOP
    PERFORM public.support_send_home(r.auth_user_id, 'leave');
  END LOOP;
END;
$do$;

DROP FUNCTION IF EXISTS public.expire_support_access();
DROP FUNCTION IF EXISTS public.set_support_access(integer);
DROP FUNCTION IF EXISTS public.support_leave();
DROP FUNCTION IF EXISTS public.support_open(uuid);
DROP FUNCTION IF EXISTS public.support_list_companies();
DROP FUNCTION IF EXISTS public.support_status();
DROP FUNCTION IF EXISTS public.support_send_home(uuid, text);

DROP TRIGGER IF EXISTS staff_profiles_support_guard ON public.staff_profiles;
DROP FUNCTION IF EXISTS public.staff_profiles_support_guard();

-- export_company_files: back to the 168 admin check.
DO $do$
DECLARE
  v_def text;
  c_new text := $q$ AND NOT sp.is_support /* [232] */$q$;
BEGIN
  SELECT pg_get_functiondef('public.export_company_files()'::regprocedure) INTO v_def;
  IF position(c_new IN v_def) = 0 THEN RAISE EXCEPTION 'Rollback 232: export_company_files edit not found'; END IF;
  EXECUTE replace(v_def, c_new, '');
END;
$do$;

-- staff_profiles_lock_guard: the 115 body.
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

DROP TABLE IF EXISTS public.support_access_log;
DROP TABLE IF EXISTS public.company_support_access;
DROP TABLE IF EXISTS public.support_agents;

DROP INDEX IF EXISTS public.staff_profiles_support_agent_company;
ALTER TABLE public.staff_profiles
  DROP COLUMN IF EXISTS support_agent_id,
  DROP COLUMN IF EXISTS is_support;

COMMIT;
