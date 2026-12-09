-- 146: Reset demo data in one transaction (Alpine demo company only).
--
-- Before: the Operations "Reset demo data" button ran a route that used the service-role key and
-- deleted + re-inserted table by table. A failure half-way left the demo half-empty.
-- Now: demo_restore(p_snapshot, p_dry_run) does everything inside one transaction, as the signed-in
-- manager (no service-role key). Normal triggers and foreign keys stay on.
--
-- p_snapshot is a JSON object { "<table>": [rows...] }. Only tables named below are accepted, and
-- only those present in the snapshot are replaced: their Alpine rows are deleted, then the snapshot
-- rows are inserted (vehicles and company_settings are upserted, never deleted).
-- Every row must belong to Alpine; ids of other companies' rows are refused.
-- p_dry_run = true runs the whole restore and rolls it back, returning the counts (for tests).
--
-- Trigger side effects handled here:
--   bookings insert provisions checklist_instances, and checklist_instances insert provisions
--   checklist_instance_items: those are removed before the snapshot's own rows go in.
--   rate_seasons insert creates rate_season_ranges, booking_extras writes booking_extras_log:
--   removed when the snapshot brings its own.
--   vehicle_issues.source_checklist_item_id and checklist_instance_items.linked_vehicle_issue_id
--   point at each other: issues go in without the item link, which is set after the items.

CREATE OR REPLACE FUNCTION public.demo_restore(p_snapshot jsonb, p_dry_run boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_alpine CONSTANT uuid := 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
  -- Insert order (parents first). Deletes run in reverse order.
  c_tables CONSTANT text[] := ARRAY[
    'customers', 'extra_categories', 'extras', 'extra_units',
    'rate_seasons', 'rate_season_ranges', 'vehicle_rates',
    'bookings', 'vehicle_blocks', 'vehicle_compliance',
    'checklist_instances', 'vehicle_issues', 'checklist_instance_items',
    'booking_requests', 'booking_extras', 'booking_extras_log', 'booking_package_items',
    'booking_charge_overrides', 'booking_drivers', 'booking_renters', 'booking_arrival_details',
    'booking_slots', 'booking_addon_requests', 'booking_equipment_checks', 'equipment_holds',
    'extra_approvals', 'contracts', 'contract_signatures', 'contract_events', 'contract_paper_scans',
    'guest_reports', 'guest_trip_photos', 'guest_feedback', 'customer_offer_sends'
  ];
  v_key    text;
  v_table  text;
  v_rows   jsonb;
  v_cols   text;
  v_set    text;
  v_n      integer;
  v_counts jsonb := '{}'::jsonb;
  v_ids    uuid[];
BEGIN
  IF public.current_staff_company_id() IS DISTINCT FROM c_alpine OR NOT coalesce(public.current_staff_can_manage(), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
    RAISE EXCEPTION 'invalid_input: snapshot must be an object' USING ERRCODE = '22023';
  END IF;

  -- Only known tables; every row of a company table belongs to Alpine.
  FOR v_key IN SELECT jsonb_object_keys(p_snapshot) LOOP
    IF NOT (v_key = ANY (c_tables) OR v_key IN ('vehicles', 'company_settings')) THEN
      RAISE EXCEPTION 'invalid_input: unknown table %', v_key USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(p_snapshot -> v_key) <> 'array' THEN
      RAISE EXCEPTION 'invalid_input: % must be an array', v_key USING ERRCODE = '22023';
    END IF;
    IF v_key NOT IN ('vehicle_compliance', 'checklist_instance_items', 'company_settings')
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_snapshot -> v_key) r
                    WHERE (r ->> 'company_id') IS DISTINCT FROM c_alpine::text) THEN
      RAISE EXCEPTION 'invalid_input: % has rows of another company', v_key USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF p_snapshot ? 'company_settings' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_snapshot -> 'company_settings') r WHERE (r ->> 'id') IS DISTINCT FROM c_alpine::text) THEN
    RAISE EXCEPTION 'invalid_input: company_settings must be Alpine' USING ERRCODE = '22023';
  END IF;
  -- An upsert must never take over another company's vehicle.
  IF p_snapshot ? 'vehicles' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_snapshot -> 'vehicles') r
         JOIN public.vehicles v ON v.id = (r ->> 'id')::uuid WHERE v.company_id <> c_alpine) THEN
    RAISE EXCEPTION 'invalid_input: vehicle id of another company' USING ERRCODE = '22023';
  END IF;
  -- Compliance rows only for Alpine vehicles (the table has no company_id).
  IF p_snapshot ? 'vehicle_compliance' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_snapshot -> 'vehicle_compliance') r
        WHERE NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = (r ->> 'vehicle_id')::uuid AND v.company_id = c_alpine)
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_snapshot -> 'vehicles', '[]')) sv
                           WHERE sv ->> 'id' = r ->> 'vehicle_id')) THEN
    RAISE EXCEPTION 'invalid_input: compliance for a vehicle outside Alpine' USING ERRCODE = '22023';
  END IF;
  -- Checklist items only for checklists in the snapshot.
  IF p_snapshot ? 'checklist_instance_items' AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_snapshot -> 'checklist_instance_items') r
        WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_snapshot -> 'checklist_instances', '[]')) i
                           WHERE i ->> 'id' = r ->> 'instance_id')) THEN
    RAISE EXCEPTION 'invalid_input: checklist items outside the snapshot checklists' USING ERRCODE = '22023';
  END IF;

  BEGIN  -- sub-transaction: a dry run rolls back everything below
    -- ── Delete: tables in the snapshot, children first ──────────────────────
    FOR i IN REVERSE array_length(c_tables, 1) .. 1 LOOP
      v_table := c_tables[i];
      CONTINUE WHEN NOT p_snapshot ? v_table;
      IF v_table = 'vehicle_compliance' THEN
        DELETE FROM public.vehicle_compliance vc USING public.vehicles v
         WHERE v.id = vc.vehicle_id AND v.company_id = c_alpine;
      ELSIF v_table = 'checklist_instance_items' THEN
        DELETE FROM public.checklist_instance_items it USING public.checklist_instances ci
         WHERE ci.id = it.instance_id AND ci.company_id = c_alpine;
      ELSE
        EXECUTE format('DELETE FROM public.%I WHERE company_id = $1', v_table) USING c_alpine;
      END IF;
    END LOOP;

    -- ── Vehicles: upsert (vehicles are never deleted) ───────────────────────
    IF p_snapshot ? 'vehicles' AND jsonb_array_length(p_snapshot -> 'vehicles') > 0 THEN
      v_rows := p_snapshot -> 'vehicles';
      SELECT string_agg(quote_ident(k), ', '), string_agg(format('%1$I = EXCLUDED.%1$I', k), ', ') FILTER (WHERE k NOT IN ('id', 'company_id'))
        INTO v_cols, v_set
        FROM (SELECT DISTINCT jsonb_object_keys(r) AS k FROM jsonb_array_elements(v_rows) r) s;
      EXECUTE format('INSERT INTO public.vehicles (%s) SELECT %s FROM jsonb_populate_recordset(NULL::public.vehicles, $1) ON CONFLICT (id) DO UPDATE SET %s',
                     v_cols, v_cols, v_set) USING v_rows;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_counts := v_counts || jsonb_build_object('vehicles', v_n);
    END IF;

    -- ── Insert: parents first ───────────────────────────────────────────────
    FOREACH v_table IN ARRAY c_tables LOOP
      CONTINUE WHEN NOT p_snapshot ? v_table;
      v_rows := p_snapshot -> v_table;

      -- Rows a trigger created when the parent went in; the snapshot brings its own.
      IF v_table = 'checklist_instances' THEN
        DELETE FROM public.checklist_instances WHERE company_id = c_alpine;
      ELSIF v_table = 'checklist_instance_items' THEN
        DELETE FROM public.checklist_instance_items it USING public.checklist_instances ci
         WHERE ci.id = it.instance_id AND ci.company_id = c_alpine;
      ELSIF v_table IN ('rate_season_ranges', 'booking_extras_log') THEN
        EXECUTE format('DELETE FROM public.%I WHERE company_id = $1', v_table) USING c_alpine;
      END IF;

      IF jsonb_array_length(v_rows) = 0 THEN
        v_counts := v_counts || jsonb_build_object(v_table, 0);
        CONTINUE;
      END IF;
      IF v_table = 'vehicle_issues' THEN
        -- The item it came from goes in later; linked after the items.
        v_rows := (SELECT jsonb_agg(r - 'source_checklist_item_id') FROM jsonb_array_elements(v_rows) r);
      END IF;
      SELECT string_agg(quote_ident(k), ', ') INTO v_cols
        FROM (SELECT DISTINCT jsonb_object_keys(r) AS k FROM jsonb_array_elements(v_rows) r) s;
      EXECUTE format('INSERT INTO public.%I (%s) SELECT %s FROM jsonb_populate_recordset(NULL::public.%I, $1)',
                     v_table, v_cols, v_cols, v_table) USING v_rows;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_counts := v_counts || jsonb_build_object(v_table, v_n);

      IF v_table = 'checklist_instance_items' AND p_snapshot ? 'vehicle_issues' THEN
        UPDATE public.vehicle_issues vi
           SET source_checklist_item_id = (r ->> 'source_checklist_item_id')::uuid
          FROM jsonb_array_elements(p_snapshot -> 'vehicle_issues') r
         WHERE vi.id = (r ->> 'id')::uuid AND vi.company_id = c_alpine
           AND (r ->> 'source_checklist_item_id') IS NOT NULL;
      END IF;
    END LOOP;

    -- ── Company settings: upsert last (extras triggers rewrite extras_catalog) ─
    IF p_snapshot ? 'company_settings' AND jsonb_array_length(p_snapshot -> 'company_settings') > 0 THEN
      v_rows := p_snapshot -> 'company_settings';
      SELECT string_agg(quote_ident(k), ', '), string_agg(format('%1$I = EXCLUDED.%1$I', k), ', ') FILTER (WHERE k <> 'id')
        INTO v_cols, v_set
        FROM (SELECT DISTINCT jsonb_object_keys(r) AS k FROM jsonb_array_elements(v_rows) r) s;
      EXECUTE format('INSERT INTO public.company_settings (%s) SELECT %s FROM jsonb_populate_recordset(NULL::public.company_settings, $1) ON CONFLICT (id) DO UPDATE SET %s',
                     v_cols, v_cols, v_set) USING v_rows;
      v_counts := v_counts || jsonb_build_object('company_settings', 1);
    END IF;

    IF p_dry_run THEN
      RAISE EXCEPTION 'demo_restore_dry_run' USING ERRCODE = 'P0001';
    END IF;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'demo_restore_dry_run' THEN
      RETURN jsonb_build_object('dry_run', true, 'counts', v_counts);
    END IF;
    RAISE;
  END;

  RETURN jsonb_build_object('dry_run', false, 'counts', v_counts);
END;
$$;

REVOKE ALL ON FUNCTION public.demo_restore(jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.demo_restore(jsonb, boolean) TO authenticated;
