-- Rollback of 239_job_claims.sql: drops job claims, the trainee flag and the job pushes.
-- staff_profiles_lock_guard goes back to its 232 definition. Queued job pushes are removed with
-- their notification types (push_outbox rows cascade).

BEGIN;

DROP TRIGGER IF EXISTS trg_push_jobs_on_rent ON public.bookings;
DROP FUNCTION IF EXISTS public.push_jobs_on_rent();
DROP FUNCTION IF EXISTS public.list_job_board(timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.withdraw_job_claim(uuid);
DROP FUNCTION IF EXISTS public.answer_job_time(uuid, boolean);
DROP FUNCTION IF EXISTS public.claim_job(uuid, timestamptz);
DROP FUNCTION IF EXISTS public.job_time(uuid);
DROP FUNCTION IF EXISTS public.job_settle(uuid);
DROP FUNCTION IF EXISTS public.job_next_pickup(uuid);
DROP FUNCTION IF EXISTS public.push_enqueue_profile(uuid, uuid, text, text, jsonb, timestamptz);

DROP TABLE IF EXISTS public.job_claims;

DELETE FROM public.push_outbox WHERE notification_type IN ('job_open', 'job_time_beaten', 'job_unclaimed', 'job_dropped');
DELETE FROM public.company_notification_settings WHERE notification_type IN ('job_open', 'job_time_beaten', 'job_unclaimed', 'job_dropped');
UPDATE public.staff_notification_prefs
   SET muted_types = array(SELECT x FROM unnest(muted_types) x WHERE x NOT IN ('job_open', 'job_time_beaten', 'job_unclaimed', 'job_dropped'))
 WHERE muted_types && ARRAY['job_open', 'job_time_beaten', 'job_unclaimed', 'job_dropped'];
DELETE FROM public.notification_types WHERE key IN ('job_open', 'job_time_beaten', 'job_unclaimed', 'job_dropped');

-- staff_profiles_lock_guard as in 232 (without is_trainee).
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
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND NOT (coalesce(public.current_user_can_manage_staff(), false)
              AND OLD.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change roles, permissions or active status' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.staff_profiles DROP COLUMN IF EXISTS is_trainee;

COMMIT;
