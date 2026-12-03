-- Rollback for migration 084: puts v_vehicle_open_issues back exactly as it was on
-- 2026-12-03 (checked live: no view options, anon and authenticated could SELECT).
-- WARNING: this re-opens the cross-company read gap. Use only if 084 breaks something.

BEGIN;

ALTER VIEW public.v_vehicle_open_issues RESET (security_invoker);

GRANT SELECT ON public.v_vehicle_open_issues TO anon;

COMMIT;
