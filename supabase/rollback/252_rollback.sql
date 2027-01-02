-- Rollback 252: no workshop jobs. The table is dropped WITH its rows (export them first if needed).

BEGIN;

DROP TABLE IF EXISTS public.workshop_jobs;
DROP FUNCTION IF EXISTS public.workshop_jobs_stamp();
DROP FUNCTION IF EXISTS public.current_staff_does_workshop();
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS workshop_jobs_enabled;

COMMIT;
