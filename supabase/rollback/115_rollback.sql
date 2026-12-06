-- Rollback of migration 115 (staff profile lock).
-- 115 only added a trigger and its function; nothing that existed before is changed, so nothing
-- needs restoring. Note: after rollback staff can again change their own role and company.

BEGIN;

DROP TRIGGER IF EXISTS staff_profiles_lock_guard ON public.staff_profiles;
DROP FUNCTION IF EXISTS public.staff_profiles_lock_guard();

COMMIT;
