-- Migration 083: ops_bookings tenant isolation
--
-- Problem (found 2026-12-03): public.ops_bookings had no view options, so it ran as
-- its owner (postgres, which bypasses RLS). Anyone holding the public anon key, or any
-- logged-in user, could read every company's bookings through the API, including
-- customer name, phone and email.
--
-- Fix:
--   1. security_invoker = true: the view runs with the caller's rights, so the RLS
--      policies of bookings / vehicles / checklist_instances / checklist_instance_items
--      scope it to the caller's company.
--   2. Revoke SELECT from anon: only staff pages read this view.
--
-- Later CREATE OR REPLACE VIEW migrations must keep this option (082 shows how).
-- Rollback: supabase/rollback/083_rollback.sql

BEGIN;

ALTER VIEW public.ops_bookings SET (security_invoker = true);

REVOKE SELECT ON public.ops_bookings FROM anon;

COMMIT;
