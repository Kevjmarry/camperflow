-- Rollback 207: "Reset demo" no longer restores staff days off. Takes the [207] edits back out of
-- the live demo_restore (each must be found exactly once). The days off already in the demo stay.

DO $do$
DECLARE
  v_new text;
  v_n   int;
  c_check text := $q$  -- [207] Days off only for Alpine staff profiles (staff profiles are not part of the reset).
  IF p_snapshot ? 'staff_unavailability' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_snapshot -> 'staff_unavailability') r
        WHERE NOT EXISTS (SELECT 1 FROM public.staff_profiles sp
                           WHERE sp.profile_id = (r ->> 'profile_id')::uuid AND sp.company_id = c_alpine)
           OR (nullif(r ->> 'decided_by', '') IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM public.staff_profiles sp
                 WHERE sp.profile_id = (r ->> 'decided_by')::uuid AND sp.company_id = c_alpine))) THEN
    RAISE EXCEPTION 'invalid_input: days off for staff outside Alpine' USING ERRCODE = '22023';
  END IF;
$q$;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_new;
  IF position(c_check IN v_new) = 0 THEN RAISE EXCEPTION 'Rollback 207: check block not found'; END IF;
  v_new := replace(v_new, c_check, '');
  SELECT count(*) INTO v_n FROM regexp_matches(v_new, $q$'customer_offer_sends', 'staff_unavailability'$q$, 'g');
  IF v_n <> 1 THEN RAISE EXCEPTION 'Rollback 207: table list found % times', v_n; END IF;
  v_new := replace(v_new, $q$'customer_offer_sends', 'staff_unavailability'$q$, $q$'customer_offer_sends'$q$);
  EXECUTE v_new;
END;
$do$;
