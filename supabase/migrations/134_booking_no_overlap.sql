-- 134: no double bookings. A booking can't be added to, or moved onto, a vehicle at a time when
-- another booking already has it. Checked in the database, so it holds for every way a booking
-- is made: the staff form, confirming a guest request, imports and calendar sync.
-- Counts bookings that hold the vehicle: confirmed, on rent, completed (not draft or cancelled).
-- Touching times are fine (return 10:00, next pickup 10:00).
-- Existing bookings are not checked or changed; a booking is checked only when it is created,
-- moved (vehicle or times change) or brought back from draft/cancelled.
-- A per-vehicle lock makes two saves at the same moment wait for each other, so both can't pass.
-- SECURITY INVOKER trigger function: it only reads bookings of the row's own company.

BEGIN;

CREATE OR REPLACE FUNCTION public.bookings_no_overlap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_other text;
BEGIN
  IF NEW.vehicle_id IS NULL OR NEW.pickup_at IS NULL OR NEW.return_at IS NULL
     OR NEW.status IN ('draft', 'cancelled') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.vehicle_id IS NOT DISTINCT FROM OLD.vehicle_id
     AND NEW.pickup_at IS NOT DISTINCT FROM OLD.pickup_at
     AND NEW.return_at IS NOT DISTINCT FROM OLD.return_at
     AND OLD.status NOT IN ('draft', 'cancelled') THEN
    RETURN NEW;  -- nothing that affects availability changed (e.g. on rent -> completed)
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-vehicle:' || NEW.vehicle_id::text, 0));

  SELECT b.booking_number INTO v_other
    FROM public.bookings b
   WHERE b.company_id = NEW.company_id
     AND b.vehicle_id = NEW.vehicle_id
     AND b.id <> NEW.id
     AND b.status NOT IN ('draft', 'cancelled')
     AND tstzrange(b.pickup_at, b.return_at, '[)') && tstzrange(NEW.pickup_at, NEW.return_at, '[)')
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'booking_overlap: the vehicle is already booked at this time (booking %)', coalesce(v_other, '?')
      USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bookings_no_overlap() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_bookings_no_overlap ON public.bookings;
CREATE TRIGGER trg_bookings_no_overlap
  BEFORE INSERT OR UPDATE OF vehicle_id, pickup_at, return_at, status ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.bookings_no_overlap();

COMMIT;
