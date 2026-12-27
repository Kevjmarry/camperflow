-- 229: "Reset demo" also brings the page-helper arrows back (demo audit, Kevin 2026-12-27).
--
-- The helper remembers per staff member which page tours they have seen (186). On a shared demo
-- login the first visitor uses the tours up for everyone after. The reset now clears the seen
-- tours of every Alpine staff member who has the helper switched ON; the switch itself is never
-- changed (staff with the helper OFF, e.g. the e2e logins, stay OFF).
-- Inside the reset's own sub-transaction, so a dry run changes nothing. Alpine only.
-- Done by editing the live definition, like 196 and 207; privileges are kept. The edit must find
-- its text exactly once, otherwise nothing changes. No service-role key.
-- Rollback: supabase/rollback/229_rollback.sql

DO $do$
DECLARE
  v_new text;
  v_n   int;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_new;

  IF position('[229]' IN v_new) > 0 THEN RAISE EXCEPTION 'demo_restore: 229 already applied'; END IF;
  SELECT count(*) INTO v_n FROM regexp_matches(v_new, $q$FOR i IN REVERSE array_length\(c_tables, 1\) \.\. 1 LOOP$q$, 'g');
  IF v_n <> 1 THEN RAISE EXCEPTION 'demo_restore: delete loop found % times', v_n; END IF;
  v_new := replace(v_new, $q$FOR i IN REVERSE array_length(c_tables, 1) .. 1 LOOP$q$, $q$-- [229] Page-helper tours come back for Alpine staff who have the helper on.
    UPDATE public.staff_helper_state SET seen = '{}', updated_at = now()
     WHERE company_id = c_alpine AND enabled AND cardinality(seen) > 0;
    FOR i IN REVERSE array_length(c_tables, 1) .. 1 LOOP$q$);

  EXECUTE v_new;
END;
$do$;
