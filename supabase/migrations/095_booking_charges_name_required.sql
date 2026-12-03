-- Migration 095: fees and packages really need a name (fix for 094)
--
-- Bug (found by e2e, PR #25): 094's check
--     CHECK (kind = 'extra' OR jsonb_typeof(name_i18n) = 'object')
-- lets a fee/package with name_i18n = NULL through: jsonb_typeof(NULL) is NULL, and a CHECK
-- that evaluates to NULL counts as passed.
--
-- Fix: replace that check with one that also requires name_i18n IS NOT NULL, under a fixed
-- name. 094 left the check unnamed, so it is looked up by its definition.
--
-- Rollback: supabase/rollback/095_rollback.sql

BEGIN;

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM   pg_constraint
    WHERE  conrelid = 'public.booking_charges'::regclass
      AND  contype  = 'c'
      AND  pg_get_constraintdef(oid) ILIKE '%kind = ''extra''%'
      AND  pg_get_constraintdef(oid) ILIKE '%jsonb_typeof(name_i18n) = ''object''%'
      AND  pg_get_constraintdef(oid) NOT ILIKE '%catalog_extra_id%'
  LOOP
    EXECUTE format('ALTER TABLE public.booking_charges DROP CONSTRAINT %I', c.conname);
    RAISE NOTICE 'dropped %', c.conname;
  END LOOP;
END $$;

ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_name_required
  CHECK (kind = 'extra' OR (name_i18n IS NOT NULL AND jsonb_typeof(name_i18n) = 'object'));

COMMIT;
