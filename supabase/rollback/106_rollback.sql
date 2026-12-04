-- Rollback for migration 106: removes everything 106 added (all objects were new; nothing
-- existing was changed, so there is no earlier definition to restore).
--
-- WARNING: this deletes the renter and driver details guests and staff have entered, and the
-- vehicle max weight / seats / berths values. Export them first if they are needed.

BEGIN;

DROP FUNCTION IF EXISTS public.guest_save_checkin(text, uuid, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.guest_get_checkin(text, uuid);

DELETE FROM public.company_addons WHERE addon_key = 'digital_contracts';

ALTER TABLE public.vehicles
  DROP COLUMN IF EXISTS max_weight_kg,
  DROP COLUMN IF EXISTS seats,
  DROP COLUMN IF EXISTS berths;

DROP TABLE IF EXISTS public.booking_drivers;
DROP TABLE IF EXISTS public.booking_renters;

COMMIT;
