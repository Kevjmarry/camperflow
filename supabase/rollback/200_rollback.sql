-- Rollback for migration 200: back to 2 drivers per booking. Refuses while a booking has a 3rd
-- to 5th driver (remove those drivers first). Edits the live definition of guest_save_checkin.
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.booking_drivers WHERE position > 2) THEN
    RAISE EXCEPTION 'Rollback 200: some bookings have more than 2 drivers; remove drivers 3-5 first';
  END IF;
END
$$;
ALTER TABLE public.booking_drivers DROP CONSTRAINT IF EXISTS booking_drivers_position_check;
ALTER TABLE public.booking_drivers ADD CONSTRAINT booking_drivers_position_check CHECK (position IN (1, 2));

DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.guest_save_checkin(text, uuid, jsonb, jsonb)'::regprocedure);
  v_new := replace(v_def, 'jsonb_array_length(p_drivers) > 5', 'jsonb_array_length(p_drivers) > 2');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'Rollback 200: the 5-driver limit was not found in guest_save_checkin';
  END IF;
  EXECUTE v_new;
END
$do$;

COMMIT;
