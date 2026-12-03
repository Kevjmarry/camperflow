-- Rollback for migration 083: puts ops_bookings back exactly as it was on 2026-12-03
-- (checked live: no view options, owner postgres, anon and authenticated could SELECT).
-- WARNING: this re-opens the cross-company read gap. Use only if 083 breaks the app.

BEGIN;

ALTER VIEW public.ops_bookings RESET (security_invoker);

GRANT SELECT ON public.ops_bookings TO anon;

COMMIT;
