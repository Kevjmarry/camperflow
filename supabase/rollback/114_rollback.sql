-- Rollback of migration 114 (booked extras per booking, staff editing, price overrides).
-- Removes the new tables, functions, triggers and columns. Nothing that existed before 114 is
-- changed by 114, so nothing needs restoring.
-- Note: booked lines, their change log, passengers and package choices on bookings, and the
-- staff "can override prices" setting are lost.

BEGIN;

DROP TRIGGER IF EXISTS booking_extras_write_log ON public.booking_extras;
DROP TRIGGER IF EXISTS booking_extras_override_guard ON public.booking_extras;
DROP TABLE IF EXISTS public.booking_extras_log;
DROP TABLE IF EXISTS public.booking_extras;
DROP FUNCTION IF EXISTS public.booking_extras_write_log();
DROP FUNCTION IF EXISTS public.booking_extras_override_guard();

DROP FUNCTION IF EXISTS public.current_staff_can_override_prices();
DROP TRIGGER IF EXISTS staff_profiles_price_permission_guard ON public.staff_profiles;
DROP FUNCTION IF EXISTS public.staff_profiles_price_permission_guard();
ALTER TABLE public.staff_profiles DROP COLUMN IF EXISTS can_override_prices;

ALTER TABLE public.bookings
  DROP COLUMN IF EXISTS package_skip,
  DROP COLUMN IF EXISTS children,
  DROP COLUMN IF EXISTS adults;

COMMIT;
