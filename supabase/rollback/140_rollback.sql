-- Rollback for migration 140: unwraps (SELECT auth.uid()) back to a bare auth.uid() call (same
-- for auth.jwt() and auth.role()) in the public schema's policies. Behaviour is identical either
-- way; this only restores the per-row evaluation. Note: it also unwraps any call that was already
-- wrapped before 140 (none were, per the Advisor list, but harmless if so).

BEGIN;

DO $$
DECLARE
  r record;
  wrapped constant text := '\( SELECT auth\.(uid|jwt|role)\(\) AS \w+\)';
  q text; c text; stmt text;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (coalesce(qual, '') ~ wrapped OR coalesce(with_check, '') ~ wrapped)
  LOOP
    q := regexp_replace(r.qual, wrapped, 'auth.\1()', 'g');
    c := regexp_replace(r.with_check, wrapped, 'auth.\1()', 'g');
    stmt := format('ALTER POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
    IF q IS NOT NULL THEN stmt := stmt || format(' USING (%s)', q); END IF;
    IF c IS NOT NULL THEN stmt := stmt || format(' WITH CHECK (%s)', c); END IF;
    EXECUTE stmt;
  END LOOP;
END
$$;

COMMIT;
