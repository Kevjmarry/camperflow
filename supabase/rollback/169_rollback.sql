-- Rollback for migration 169 (setup guest details). Dropping a column also drops its column grants.
-- The values typed into these fields are lost (child berths, deposit return days, FAQ link).

BEGIN;

REVOKE SELECT (pickup_time, dropoff_time, map_link, driver_min_licence_years, deposit_amount, booking_currency)
  ON public.company_settings FROM anon;
REVOKE SELECT (address) ON public.companies FROM anon;

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS faq_url,
  DROP COLUMN IF EXISTS deposit_return_working_days,
  DROP COLUMN IF EXISTS deposit_return_days;

ALTER TABLE public.vehicles
  DROP COLUMN IF EXISTS child_berths;

-- registration_plate: only if the pre-check showed is_nullable = NO before 169 (vans added
-- without a plate get an empty plate so the old rule can come back):
-- UPDATE public.vehicles SET registration_plate = '' WHERE registration_plate IS NULL;
-- ALTER TABLE public.vehicles ALTER COLUMN registration_plate SET NOT NULL;

COMMIT;
