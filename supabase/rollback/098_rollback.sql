-- Rollback for migration 098: restores the live state before 098.
-- Before 098 the function did not exist, so the rollback removes it.

BEGIN;

DROP FUNCTION IF EXISTS public.get_widget_request_options(uuid);

COMMIT;
