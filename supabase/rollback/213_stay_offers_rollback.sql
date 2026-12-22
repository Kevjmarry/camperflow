-- Rollback for migration 213: removes personal short-stay links (table, functions, trigger).
-- Requests already sent through a link stay as they are.
BEGIN;

DROP FUNCTION IF EXISTS public.use_stay_offer(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.get_stay_offer(uuid, uuid);
DROP TABLE IF EXISTS public.stay_offers;
DROP FUNCTION IF EXISTS public.stay_offers_check_vehicle();

COMMIT;
