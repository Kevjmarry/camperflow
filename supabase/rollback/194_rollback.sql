-- Rollback for 194_locations.sql. Puts get_guest_trip_info back to its 193 form (without 'locations')
-- and removes the sites, pair prices, site columns, triggers and functions. Site data is lost.

BEGIN;

DO $$
DECLARE
  def text;
  n   int;
  pat text := '''locations'',\s*public\.booking_locations_json\(b\.id\),\s*';
BEGIN
  def := pg_get_functiondef('public.get_guest_trip_info(text, uuid)'::regprocedure);
  SELECT count(*) INTO n FROM regexp_matches(def, pat, 'g');
  IF n = 1 THEN
    EXECUTE regexp_replace(def, pat, '');
  ELSIF n <> 0 THEN
    RAISE EXCEPTION 'get_guest_trip_info: expected one match, found %', n;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS booking_requests_copy_locations ON public.booking_requests;
DROP TRIGGER IF EXISTS booking_requests_check_locations ON public.booking_requests;
DROP TRIGGER IF EXISTS bookings_check_locations ON public.bookings;
DROP TRIGGER IF EXISTS vehicles_check_locations ON public.vehicles;

DROP FUNCTION IF EXISTS public.booking_locations_json(uuid);
DROP FUNCTION IF EXISTS public.copy_request_locations();
DROP FUNCTION IF EXISTS public.set_request_locations(uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.get_widget_locations(uuid);
DROP FUNCTION IF EXISTS public.check_row_locations();

ALTER TABLE public.bookings
  DROP COLUMN IF EXISTS pickup_location_id,
  DROP COLUMN IF EXISTS return_location_id,
  DROP COLUMN IF EXISTS one_way_fee;
ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS pickup_location_id,
  DROP COLUMN IF EXISTS return_location_id,
  DROP COLUMN IF EXISTS one_way_fee;
ALTER TABLE public.vehicles DROP COLUMN IF EXISTS home_location_id;

DROP TABLE IF EXISTS public.company_location_fees;
DROP TABLE IF EXISTS public.company_locations;

COMMIT;
