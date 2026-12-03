-- Migration 089: anonymous visitors can no longer call internal SECURITY DEFINER functions
--
-- Audit (2026-12-03): these 17 SECURITY DEFINER functions were callable by anon (not logged
-- in). Several change data for any id passed in (create/resolve/reopen vehicle issues,
-- provision templates, refresh demo company, recompute/ensure checklists). The app never
-- calls them without a logged-in user (signup uses the server key; guest pages only read).
-- Checked read-only: no RLS policy or view uses them. Some SECURITY INVOKER trigger
-- functions call them on bookings / vehicle issues / compliance writes, which anon cannot do.
--
-- Logged-in staff (authenticated) and the server (service_role) keep EXECUTE.
-- Trigger functions and RLS helper functions are untouched.
-- Rollback: supabase/rollback/089_rollback.sql

BEGIN;

REVOKE EXECUTE ON FUNCTION public.create_vehicle_issue_from_checklist_flag(uuid, uuid, uuid, uuid, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_vehicle_issue_from_checklist_flag(uuid, uuid, uuid, uuid, text, text, text, boolean) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_resolve_issue_flag(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_resolve_issue_flag(uuid, uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.generate_booking_checklists(uuid, checklist_type) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_booking_checklists(uuid, checklist_type) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.provision_default_checklist_templates(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_default_checklist_templates(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.recompute_checklist_instance_status(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recompute_checklist_instance_status(uuid, uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.recompute_vehicle_readiness(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recompute_vehicle_readiness(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.refresh_demo_company(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_demo_company(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.reopen_vehicle_issue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_vehicle_issue(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.resolve_vehicle_issue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_vehicle_issue(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.ensure_booking_checklists(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_booking_checklists(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.ensure_cleaning_checklist_for_booking(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_cleaning_checklist_for_booking(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.ensure_mechanical_checklist_for_booking(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_mechanical_checklist_for_booking(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.evaluate_vehicle_readiness(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.evaluate_vehicle_readiness(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_calculate_vehicle_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_calculate_vehicle_status(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.fn_vehicle_has_blocking_compliance_issue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_vehicle_has_blocking_compliance_issue(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.vehicle_has_unresolved_blocking_issues(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vehicle_has_unresolved_blocking_issues(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.vehicle_is_ready(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vehicle_is_ready(uuid) TO authenticated, service_role;

COMMIT;
