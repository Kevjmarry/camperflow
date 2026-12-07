-- Migration 139: Supabase Performance Advisor "Duplicate Index" (2026-12-06). Three tables carry
-- two identical indexes each; every write updates both. One of each pair is dropped:
--   booking_import_links: booking_import_unique_source = bookings_import_source_unique
--   checklist_templates:  checklist_templates_company_id_idx = idx_checklist_templates_company
--   vehicle_issues:       idx_vehicle_issues_vehicle_resolved_blocking = idx_vehicle_issues_unresolved (004a)
-- Safe by construction: an index is dropped only if its twin still exists, both are truly identical
-- (table, columns, operator classes, expressions, WHERE clause, uniqueness), and it doesn't back a
-- constraint. If the first-named one backs a constraint, its twin is dropped instead.
-- Rollback: supabase/rollback/139_rollback.sql (live definitions from the pre-check).

BEGIN;

DO $$
DECLARE
  pair text[];
  pairs text[][] := ARRAY[
    ARRAY['booking_import_unique_source', 'bookings_import_source_unique'],
    ARRAY['checklist_templates_company_id_idx', 'idx_checklist_templates_company'],
    ARRAY['idx_vehicle_issues_vehicle_resolved_blocking', 'idx_vehicle_issues_unresolved']
  ];
  a oid; b oid; victim oid;
  victim_name text;
  same boolean;
BEGIN
  FOREACH pair SLICE 1 IN ARRAY pairs LOOP
    a := to_regclass('public.' || quote_ident(pair[1]));
    b := to_regclass('public.' || quote_ident(pair[2]));
    IF a IS NULL OR b IS NULL THEN
      RAISE NOTICE 'skip %/%: one of them is gone', pair[1], pair[2];
      CONTINUE;
    END IF;

    SELECT x.indrelid = y.indrelid AND x.indkey = y.indkey AND x.indclass = y.indclass
       AND x.indisunique = y.indisunique
       AND coalesce(pg_get_expr(x.indexprs, x.indrelid), '') = coalesce(pg_get_expr(y.indexprs, y.indrelid), '')
       AND coalesce(pg_get_expr(x.indpred, x.indrelid), '') = coalesce(pg_get_expr(y.indpred, y.indrelid), '')
      INTO same
      FROM pg_index x, pg_index y
     WHERE x.indexrelid = a AND y.indexrelid = b;
    IF NOT same THEN
      RAISE NOTICE 'skip %/%: not identical', pair[1], pair[2];
      CONTINUE;
    END IF;

    victim := CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = a) THEN b ELSE a END;
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = victim) THEN
      RAISE NOTICE 'skip %/%: both back a constraint', pair[1], pair[2];
      CONTINUE;
    END IF;

    SELECT relname INTO victim_name FROM pg_class WHERE oid = victim;
    EXECUTE format('DROP INDEX public.%I', victim_name);
    RAISE NOTICE 'dropped %', victim_name;
  END LOOP;
END
$$;

COMMIT;
