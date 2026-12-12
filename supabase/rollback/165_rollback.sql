-- Rollback for migration 165 (everything in it is new): the delete function, the deletion log
-- and the two company columns. Run the cleanup job in dry-run (or switch it off) first.
-- Note: dropping company_deletion_log loses the record of companies already deleted.
BEGIN;
DROP FUNCTION IF EXISTS public.delete_company_data(uuid);
DROP TABLE IF EXISTS public.company_deletion_log;
ALTER TABLE public.companies
  DROP COLUMN IF EXISTS deletion_warning_sent_at,
  DROP COLUMN IF EXISTS cancelled_at;
COMMIT;
