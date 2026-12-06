-- Migration 138: Supabase Security Advisor "Function Search Path Mutable" (2026-12-06).
-- Pins search_path on the 32 public functions the Advisor listed (get_user_company_id and
-- is_staff_user were done in 136). Without a fixed search_path, a function can resolve a table or
-- function name to an object in another schema. 'public, extensions' keeps every unqualified name
-- resolving exactly as today (extension functions live in public or extensions; pg_catalog is
-- always searched first). Function bodies are not changed.
-- Skipped: functions that belong to an extension (e.g. moddatetime), and any that already have a
-- search_path. Rollback: supabase/rollback/138_rollback.sql

BEGIN;

DO $$
DECLARE
  r record;
  n integer := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND p.proname = ANY (ARRAY[
    'generate_booking_number', 'set_compliance_type_normalized_name', 'prevent_system_template_delete', 'delete_unused_custom_compliance_type',
    'trg_ensure_cleaning_checklist', 'handle_updated_at', 'recalc_vehicle_status', 'prevent_system_template_mutations',
    'fn_update_vehicle_status_from_booking', 'trg_cleanup_checklists_on_unconfirm', 'fn_update_vehicle_status_from_issue', 'revert_booking_handover',
    'ensure_return_checklist_for_booking', 'moddatetime', 'copy_template_items_to_instance', 'validate_handover_before_on_rent',
    'trg_eval_vehicle_readiness_from_issue_flags', 'validate_return_before_ready', 'sync_vehicle_on_booking_change', 'trg_vehicle_recalculate_status_on_compliance',
    'trg_vehicle_recalculate_status_on_compliance_type', 'recompute_vehicle_readiness', 'ensure_cleaning_checklist_for_booking', 'ensure_mechanical_checklist_for_booking',
    'ensure_booking_checklists', 'provision_default_checklist_templates', 'refresh_demo_company', 'assert_evidence_group_append_only',
    'notification_audience_matches', 'notification_in_quiet_hours', 'notification_daytime_from', 'push_secret_ok'
      ])
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
      AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) c WHERE c LIKE 'search_path=%')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions', r.sig);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'search_path pinned on % functions', n;
END
$$;

COMMIT;
