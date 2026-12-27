-- Rollback 229: "Reset demo" no longer clears the page-helper tours. Takes the [229] edit back out
-- of the live demo_restore (it must be found exactly once). Seen tours are not touched.

DO $do$
DECLARE
  v_new text;
  c_edit text := $q$-- [229] Page-helper tours come back for Alpine staff who have the helper on.
    UPDATE public.staff_helper_state SET seen = '{}', updated_at = now()
     WHERE company_id = c_alpine AND enabled AND cardinality(seen) > 0;
    $q$;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_new;
  IF position(c_edit IN v_new) = 0 THEN RAISE EXCEPTION 'Rollback 229: edit not found'; END IF;
  v_new := replace(v_new, c_edit, '');
  EXECUTE v_new;
END;
$do$;
