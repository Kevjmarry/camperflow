-- Rollback for migration 139: recreates whichever index of each pair was dropped, from the live
-- definition of its identical twin (pg_get_indexdef), under its original name.

BEGIN;

DO $$
DECLARE
  pair text[];
  pairs text[][] := ARRAY[
    ARRAY['booking_import_unique_source', 'bookings_import_source_unique'],
    ARRAY['checklist_templates_company_id_idx', 'idx_checklist_templates_company'],
    ARRAY['idx_vehicle_issues_vehicle_resolved_blocking', 'idx_vehicle_issues_unresolved']
  ];
  have text; missing text; def text;
BEGIN
  FOREACH pair SLICE 1 IN ARRAY pairs LOOP
    IF to_regclass('public.' || quote_ident(pair[1])) IS NULL AND to_regclass('public.' || quote_ident(pair[2])) IS NOT NULL THEN
      missing := pair[1]; have := pair[2];
    ELSIF to_regclass('public.' || quote_ident(pair[2])) IS NULL AND to_regclass('public.' || quote_ident(pair[1])) IS NOT NULL THEN
      missing := pair[2]; have := pair[1];
    ELSE
      CONTINUE;
    END IF;
    def := pg_get_indexdef(to_regclass('public.' || quote_ident(have)));
    -- "CREATE [UNIQUE] INDEX <have> ON ..." -> same definition under the missing name
    def := regexp_replace(def, '^(CREATE (UNIQUE )?INDEX )' || quote_ident(have) || ' ', '\1' || quote_ident(missing) || ' ');
    EXECUTE def;
    RAISE NOTICE 'recreated %', missing;
  END LOOP;
END
$$;

COMMIT;
