-- Rollback for migration 134: removes the double-booking check (134 only adds objects).

BEGIN;

DROP TRIGGER IF EXISTS trg_bookings_no_overlap ON public.bookings;
DROP FUNCTION IF EXISTS public.bookings_no_overlap();

COMMIT;
