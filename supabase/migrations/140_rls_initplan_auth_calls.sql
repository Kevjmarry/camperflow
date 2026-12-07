-- Migration 140: Supabase Performance Advisor "Auth RLS Initialization Plan" (2026-12-06, 38
-- policies). A policy that calls auth.uid() / auth.jwt() / auth.role() directly re-runs it for every
-- row; written as (SELECT auth.uid()) Postgres runs it once per query. Same result, faster.
-- Generic: every policy in the public schema whose USING or WITH CHECK still has a bare call is
-- rewritten with ALTER POLICY (roles, command and the rest of the expression are unchanged).
-- Calls already wrapped (shown by Postgres as "( SELECT auth.uid() AS uid)") are left alone.
-- Rollback: supabase/rollback/140_rollback.sql

BEGIN;

DO $$
DECLARE
  r record;
  bare constant text := '(?<!SELECT )auth\.(uid|jwt|role)\(\)';
  q text; c text; stmt text;
  n integer := 0;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (coalesce(qual, '') ~ bare OR coalesce(with_check, '') ~ bare)
  LOOP
    q := regexp_replace(r.qual, bare, '(SELECT auth.\1())', 'g');
    c := regexp_replace(r.with_check, bare, '(SELECT auth.\1())', 'g');
    stmt := format('ALTER POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
    IF q IS NOT NULL THEN stmt := stmt || format(' USING (%s)', q); END IF;
    IF c IS NOT NULL THEN stmt := stmt || format(' WITH CHECK (%s)', c); END IF;
    EXECUTE stmt;
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'rewrote % policies', n;
END
$$;

COMMIT;
