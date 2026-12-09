-- Rollback 148: put the second 'booking_slots' entry back (the list as 147 left it).
DO $do$
DECLARE
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_old;
  v_new := replace(v_old, $q$'extra_units', 'booking_charges',$q$, $q$'extra_units', 'booking_charges', 'booking_slots',$q$);
  IF v_new = v_old THEN
    RAISE EXCEPTION 'demo_restore: list not as 148 left it';
  END IF;
  EXECUTE v_new;
END;
$do$;
