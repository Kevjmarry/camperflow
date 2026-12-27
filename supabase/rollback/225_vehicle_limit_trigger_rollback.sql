-- Rollback 225: remove the van-limit trigger and its function (both new in 225; nothing live
-- was replaced, so there is no older definition to put back).
BEGIN;
DROP TRIGGER IF EXISTS vehicles_van_limit ON public.vehicles;
DROP FUNCTION IF EXISTS public.enforce_vehicle_limit();
COMMIT;
