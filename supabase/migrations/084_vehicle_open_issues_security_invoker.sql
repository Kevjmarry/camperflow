-- Migration 084: v_vehicle_open_issues tenant isolation
--
-- Problem (found 2026-12-03): public.v_vehicle_open_issues (created out-of-band, not
-- in any earlier migration, not used by app code) had no view options, so it ran as
-- its owner and bypassed RLS. Anyone with the public anon key could read every
-- company's open vehicle issues: plates, issue text, booking dates.
--
-- Fix (same as 083 for ops_bookings):
--   1. security_invoker = true: RLS of vehicle_issues / vehicles / bookings /
--      checklist_instances scopes it to the caller's company.
--   2. Revoke SELECT from anon.
--
-- Rollback: supabase/rollback/084_rollback.sql

BEGIN;

ALTER VIEW public.v_vehicle_open_issues SET (security_invoker = true);

REVOKE SELECT ON public.v_vehicle_open_issues FROM anon;

COMMIT;
