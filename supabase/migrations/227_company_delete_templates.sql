-- 227: deleting a whole company also deletes its system checklist templates (launch check 2026-12-27).
-- delete_company_data() (165) failed for every real company: the delete of public.companies cascades
-- to checklist_templates, and two live guard triggers (prevent_system_template_mutations,
-- prevent_system_template_delete; defined only in the live database) refuse to delete any
-- is_system template. So the 90-day account cleanup could never delete a company.
-- Fix: delete_company_data() marks the transaction with the company it is deleting
-- (set_config(..., is_local => true)); the two guards let a system template go only when it belongs
-- to exactly that company. Staff deleting or editing system templates is refused as before.
-- Function bodies below = live definitions (read 2026-12-27) plus the marker check; 165's
-- delete_company_data unchanged apart from the set_config line.
-- Rollback: supabase/rollback/227_company_delete_templates_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_system_template_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF OLD.is_system = true
     AND OLD.company_id::text IS DISTINCT FROM current_setting('camperflow.deleting_company', true) THEN
    RAISE EXCEPTION 'System checklist templates cannot be deleted (id: %)', OLD.id;
  END IF;
  RETURN OLD;
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_system_template_mutations()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
begin
  -- Block deleting system templates (except while delete_company_data() deletes that whole company, 227)
  if (tg_op = 'DELETE') then
    if old.is_system = true
       and old.company_id::text is distinct from current_setting('camperflow.deleting_company', true) then
      raise exception 'System checklist templates cannot be deleted.';
    end if;
    return old;
  end if;

  -- Block updating protected fields on system templates
  if (tg_op = 'UPDATE') then
    if old.is_system = true then
      -- allow ONLY `active` to change
      if new.active is distinct from old.active then
        new.company_id := old.company_id;
        new.scope := old.scope;
        new.type := old.type;
        new.vehicle_id := old.vehicle_id;
        new.title := old.title;
        new.created_at := old.created_at;
        new.requires_signature := old.requires_signature;
        new.name := old.name;
        new.visibility := old.visibility;
        new.applies_to := old.applies_to;
        new.audience := old.audience;
        new.is_system := old.is_system;
        return new;
      end if;

      -- if anything else attempted (including no-op), forbid changes
      if row(new.*) is distinct from row(old.*) then
        raise exception 'System checklist templates are locked. Only "active" can be changed.';
      end if;

      return new;
    end if;

    return new;
  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.delete_company_data(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_c        record;
  v_table    text;
  v_left     boolean;
  v_bookings integer;
  v_vehicles integer;
BEGIN
  SELECT id, name, billing_exempt, subscription_status INTO v_c
    FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF v_c.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_c.billing_exempt
     OR p_company_id IN ('aa8c5a35-8c06-4dee-8c13-7b3523f549d2'::uuid, 'e2eb0000-0000-4000-8000-00000000000b'::uuid)
     OR EXISTS (SELECT 1 FROM public.company_settings s WHERE s.id = p_company_id AND s.demo_frozen_date IS NOT NULL)
     OR v_c.subscription_status IN ('active', 'trialing', 'past_due') THEN
    RAISE EXCEPTION 'protected_company' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_bookings FROM public.bookings WHERE company_id = p_company_id;
  SELECT count(*) INTO v_vehicles FROM public.vehicles WHERE company_id = p_company_id;

  -- Rows that the company delete would not reach on its own (live check 2026-12-12):
  --   checklist_reopen_history has no link to its checklist; customers and company_settings have
  --   no link to the company; guest_feedback's link blocks the delete instead of following it.
  DELETE FROM public.checklist_reopen_history h
   WHERE h.checklist_instance_id IN (
     SELECT ci.id FROM public.checklist_instances ci
      WHERE ci.company_id = p_company_id
         OR ci.booking_id IN (SELECT b.id FROM public.bookings b WHERE b.company_id = p_company_id)
         OR ci.vehicle_id IN (SELECT v.id FROM public.vehicles v WHERE v.company_id = p_company_id));
  DELETE FROM public.guest_feedback   WHERE company_id = p_company_id;
  DELETE FROM public.customers        WHERE company_id = p_company_id;
  DELETE FROM public.company_settings WHERE id = p_company_id;
  -- Everything else follows the company (ON DELETE CASCADE, directly or through bookings,
  -- vehicles, checklists, extras, contracts, rentals ...).
  -- 227: the system checklist template guards let this company's templates go in this transaction only.
  PERFORM pg_catalog.set_config('camperflow.deleting_company', p_company_id::text, true);
  DELETE FROM public.companies WHERE id = p_company_id;

  -- Safety net: no table may still hold a row of this company. Any left-over undoes everything.
  FOR v_table IN
    SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND t.table_type = 'BASE TABLE'
       AND c.table_name NOT LIKE 'demo\_backup\_%' AND c.table_name <> 'company_deletion_log'
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1)', v_table) INTO v_left USING p_company_id;
    IF v_left THEN RAISE EXCEPTION 'leftover_rows: %', v_table USING ERRCODE = 'P0001'; END IF;
  END LOOP;

  RETURN jsonb_build_object('company_id', p_company_id, 'bookings', v_bookings, 'vehicles', v_vehicles);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_company_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_company_data(uuid) TO service_role;

COMMIT;
