-- Rollback for 245_problem_jobs.sql. vehicle_issues before 245 (live, checked 2027-01-01) had no owner
-- columns and no guard trigger; its policies are unchanged by 245.

BEGIN;

DROP FUNCTION IF EXISTS public.set_issue_owner(uuid, uuid, timestamptz);
DROP TRIGGER IF EXISTS trg_vehicle_issues_owner_guard ON public.vehicle_issues;
DROP FUNCTION IF EXISTS public.vehicle_issues_owner_guard();
DROP INDEX IF EXISTS public.idx_vehicle_issues_owner_open;
ALTER TABLE public.vehicle_issues
  DROP COLUMN IF EXISTS assigned_at,
  DROP COLUMN IF EXISTS assigned_by,
  DROP COLUMN IF EXISTS planned_at,
  DROP COLUMN IF EXISTS assigned_profile_id;

COMMIT;
