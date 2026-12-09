-- 148: demo_restore listed 'booking_slots' twice (146 had it; 147 added it again), so a demo
-- snapshot with time slots would insert them twice and fail. This takes out the copy 147 added;
-- the original place in the list (after booking_arrival_details) stays. booking_slots refer only
-- to the company, so either place works.
-- Done by editing the live definition, like 147; privileges are kept.
-- Rollback: supabase/rollback/148_rollback.sql

DO $do$
DECLARE
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_old;
  v_new := replace(v_old, $q$'booking_charges', 'booking_slots',$q$, $q$'booking_charges',$q$);
  IF v_new = v_old THEN
    RAISE EXCEPTION 'demo_restore: the second booking_slots entry was not found (already applied?)';
  END IF;
  EXECUTE v_new;
END;
$do$;
