-- Rollback for migration 100: restores the live state before 100.
-- Before 100 neither object existed, so the rollback removes them (all export links stop working).

BEGIN;

DROP FUNCTION IF EXISTS public.get_vehicle_ical(uuid);
DROP TABLE IF EXISTS public.vehicle_ical_exports;

COMMIT;
