-- Rollback 147: take the two table names out of demo_restore's list again.
DO $do$
DECLARE
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_old;
  v_new := replace(v_old, $q$, 'booking_charges', 'booking_slots',$q$, $q$,$q$);
  IF v_new = v_old THEN
    RAISE EXCEPTION 'demo_restore: 147 table names not found';
  END IF;
  EXECUTE v_new;
END;
$do$;
