-- Rollback for migration 117 (equipment checks). Nothing existing was changed by 117, so this only
-- removes what it added. Units it blocked stay blocked (managers can unblock them on the Pricing page).

BEGIN;

DROP FUNCTION IF EXISTS public.record_equipment_check(uuid, text, text, text, integer, text);
DROP FUNCTION IF EXISTS public.booking_equipment_items(uuid);
DROP TABLE IF EXISTS public.booking_equipment_checks;

COMMIT;
