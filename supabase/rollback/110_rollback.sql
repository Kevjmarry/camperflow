-- Rollback for migration 110 (guest trip status + Park4night setting).
-- Nothing existed before 110 for these, so rolling back only removes them.

BEGIN;

DROP FUNCTION IF EXISTS public.get_guest_trip_status(text, uuid);

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS guest_park4night_enabled;

COMMIT;
