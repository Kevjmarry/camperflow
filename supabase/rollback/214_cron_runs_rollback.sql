-- Rollback for migration 214 (nightly job check). Nothing existed before 214.
BEGIN;
DROP FUNCTION IF EXISTS public.cron_health();
DROP TABLE IF EXISTS public.cron_runs;
COMMIT;
