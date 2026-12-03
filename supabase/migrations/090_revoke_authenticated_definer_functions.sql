-- Migration 090: logged-in users can no longer call internal SECURITY DEFINER functions
--
-- After 089 (anon revoked), authenticated could still call these 13 functions with any
-- company/booking/issue/vehicle id, and they have no company check (e.g. resolve another
-- company's vehicle issue). Nothing needs them as authenticated (checked 2026-12-03):
--   - the app never calls them via RPC (signup uses the service-role server key);
--   - no RLS policy or view uses them;
--   - no SECURITY INVOKER function calls them (the 4 functions that invoker triggers do
--     call, recompute_vehicle_readiness, ensure_cleaning/mechanical_checklist_for_booking
--     and fn_calculate_vehicle_status, keep authenticated EXECUTE);
--   - calls from other SECURITY DEFINER functions run as the owner and are unaffected.
-- service_role (server) keeps EXECUTE.
--
-- Rollback: supabase/rollback/090_rollback.sql

BEGIN;

REVOKE EXECUTE ON FUNCTION public.create_vehicle_issue_from_checklist_flag(uuid, uuid, uuid, uuid, text, text, text, boolean) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_resolve_issue_flag(uuid, uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.generate_booking_checklists(uuid, checklist_type) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.provision_default_checklist_templates(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.recompute_checklist_instance_status(uuid, uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.refresh_demo_company(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.reopen_vehicle_issue(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.resolve_vehicle_issue(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_booking_checklists(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.evaluate_vehicle_readiness(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_vehicle_has_blocking_compliance_issue(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.vehicle_has_unresolved_blocking_issues(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.vehicle_is_ready(uuid) FROM authenticated;

COMMIT;
