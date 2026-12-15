-- Rollback for migration 190: removes instant_fallback (the widget API then answers
-- "payment unavailable" again when Stripe fails, as after 189).
BEGIN;
DROP FUNCTION IF EXISTS public.instant_fallback(uuid, uuid);
COMMIT;
