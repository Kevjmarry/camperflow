-- 147: the demo reset (146) also restores the price list: fees and packages (booking_charges)
-- and pick-up / return time slots (booking_slots). booking_package_items and
-- booking_charge_overrides were already in the list (after booking_charges once it is added).
-- Same function, two more table names near the start of the list; nothing else changes.
-- Done by editing the live definition, so the statement stays short; privileges are kept.

DO $do$
DECLARE
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_old;
  v_new := replace(v_old,
    $q$'customers', 'extra_categories', 'extras', 'extra_units',$q$,
    $q$'customers', 'extra_categories', 'extras', 'extra_units', 'booking_charges', 'booking_slots',$q$);
  IF v_new = v_old THEN
    RAISE EXCEPTION 'demo_restore: table list not found (already applied?)';
  END IF;
  EXECUTE v_new;
END;
$do$;
