-- Rollback for migration 089: lets anon (and PUBLIC, the default) execute these functions again,
-- as they were before 089.

BEGIN;

GRANT EXECUTE ON FUNCTION public.create_vehicle_issue_from_checklist_flag(uuid, uuid, uuid, uuid, text, text, text, boolean) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_resolve_issue_flag(uuid, uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_booking_checklists(uuid, checklist_type) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_default_checklist_templates(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recompute_checklist_instance_status(uuid, uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recompute_vehicle_readiness(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_demo_company(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_vehicle_issue(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_vehicle_issue(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_booking_checklists(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_cleaning_checklist_for_booking(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_mechanical_checklist_for_booking(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.evaluate_vehicle_readiness(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_calculate_vehicle_status(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_vehicle_has_blocking_compliance_issue(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vehicle_has_unresolved_blocking_issues(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vehicle_is_ready(uuid) TO PUBLIC, anon;

COMMIT;
