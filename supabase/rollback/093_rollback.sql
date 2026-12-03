-- Rollback for migration 093: restores the live state before 093.
-- Before 093 none of these objects existed, so the rollback removes them.
-- WARNING: deletes all seasons and vehicle prices entered since 093.
-- The btree_gist extension is left installed (harmless; other objects may use it).

BEGIN;

DROP TABLE IF EXISTS public.vehicle_rates;
DROP TABLE IF EXISTS public.rate_seasons;

DROP FUNCTION IF EXISTS public.current_staff_can_manage();

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS booking_currency,
  DROP COLUMN IF EXISTS booking_price_unit;

COMMIT;
