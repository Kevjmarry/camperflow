-- 207: "Reset demo" also restores staff days off (Kevin, 2026-12-22): the Alpine demo shows one
-- approved day off and one request waiting for the manager (lib/demo/story.ts).
--
-- demo_restore (146, edited by 147/148/196) accepts staff_unavailability, for Alpine only, with the
-- same checks as every other table, plus: every profile_id and decided_by must be an Alpine staff
-- profile (staff profiles are not part of the reset). Inserted last, deleted first.
-- Done by editing the live definition, like 196; privileges are kept. Each edit must find its text
-- exactly once, otherwise nothing changes. No service-role key.
-- Rollback: supabase/rollback/207_rollback.sql

DO $do$
DECLARE
  v_old text;
  v_new text;
  v_n   int;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_old;
  v_new := v_old;

  -- 1. The table in the list, last (parents first; deletes run in reverse).
  SELECT count(*) INTO v_n FROM regexp_matches(v_new, $q$'customer_offer_sends'$q$, 'g');
  IF v_n <> 1 THEN RAISE EXCEPTION 'demo_restore: table list end found % times (already applied?)', v_n; END IF;
  v_new := replace(v_new, $q$'customer_offer_sends'$q$, $q$'customer_offer_sends', 'staff_unavailability'$q$);

  -- 2. Days off only for Alpine staff, just before the checklist-items check (the live definition
  --    has no comments, so the anchor is that check's first line).
  SELECT count(*) INTO v_n FROM regexp_matches(v_new, $q$IF p_snapshot \? 'checklist_instance_items' AND EXISTS \($q$, 'g');
  IF v_n <> 1 THEN RAISE EXCEPTION 'demo_restore: checklist check found % times', v_n; END IF;
  v_new := replace(v_new, $q$  IF p_snapshot ? 'checklist_instance_items' AND EXISTS ($q$, $q$  -- [207] Days off only for Alpine staff profiles (staff profiles are not part of the reset).
  IF p_snapshot ? 'staff_unavailability' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_snapshot -> 'staff_unavailability') r
        WHERE NOT EXISTS (SELECT 1 FROM public.staff_profiles sp
                           WHERE sp.profile_id = (r ->> 'profile_id')::uuid AND sp.company_id = c_alpine)
           OR (nullif(r ->> 'decided_by', '') IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM public.staff_profiles sp
                 WHERE sp.profile_id = (r ->> 'decided_by')::uuid AND sp.company_id = c_alpine))) THEN
    RAISE EXCEPTION 'invalid_input: days off for staff outside Alpine' USING ERRCODE = '22023';
  END IF;
  IF p_snapshot ? 'checklist_instance_items' AND EXISTS ($q$);

  EXECUTE v_new;
END;
$do$;
