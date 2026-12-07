-- Rollback for migration 138: removes the pinned search_path again from the same functions
-- (before 138 none of them had one: that is what the Advisor reported).

BEGIN;

DO $$
DECLARE
  r record;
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
      AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) c WHERE c = 'search_path=public, extensions')
  LOOP
    EXECUTE format('ALTER FUNCTION %s RESET search_path', r.sig);
  END LOOP;
END
$$;

COMMIT;
