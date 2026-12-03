-- Rollback for migration 085: puts public.companies back exactly as it was on 2026-12-03
-- (checked live: RLS off, no policies; anon and authenticated had DELETE, INSERT,
-- REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE).
-- WARNING: this re-opens full public read/write access to companies. Use only if 085
-- breaks the app, and re-apply a fix as soon as possible.

BEGIN;

DROP POLICY IF EXISTS companies_guest_select ON public.companies;
DROP POLICY IF EXISTS companies_staff_select_own ON public.companies;
DROP POLICY IF EXISTS companies_staff_update_own ON public.companies;

-- Clears the column-level grants added by 085, then restores the old table grants.
REVOKE ALL ON public.companies FROM anon, authenticated;
GRANT ALL ON public.companies TO anon, authenticated;

ALTER TABLE public.companies DISABLE ROW LEVEL SECURITY;

COMMIT;
