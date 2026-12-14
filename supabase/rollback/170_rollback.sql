-- Rollback for 170_vehicle_lifecycle.sql
-- Removes the delete guard, takes the lifecycle condition back out of the five patched
-- functions (restoring their pre-170 live definitions), then drops the columns.
-- Note: the sold/archived state of vans is lost.

BEGIN;

DROP TRIGGER IF EXISTS vehicles_block_delete_with_bookings ON public.vehicles;
DROP FUNCTION IF EXISTS public.vehicles_block_delete_with_bookings();

DO $$
DECLARE
  fname text;
  fn    oid;
  def   text;
  pat   constant text := ' AND v\.lifecycle_status = ''active''';
BEGIN
  FOREACH fname IN ARRAY ARRAY['get_widget_pricing', 'get_widget_request_options',
                               'submit_booking_request', 'queue_compliance_pushes',
                               'get_webmaster_setup'] LOOP
    SELECT p.oid INTO fn FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = fname;
    IF fn IS NULL THEN
      RAISE EXCEPTION '%: function not found', fname;
    END IF;
    def := pg_get_functiondef(fn);
    IF (SELECT count(*) FROM regexp_matches(def, pat, 'g')) <> 1 THEN
      RAISE EXCEPTION '%: expected exactly one lifecycle condition', fname;
    END IF;
    EXECUTE regexp_replace(def, pat, '');
  END LOOP;
END
$$;

DROP INDEX IF EXISTS public.vehicles_company_lifecycle_idx;
ALTER TABLE public.vehicles DROP CONSTRAINT IF EXISTS vehicles_retired_note_length;
ALTER TABLE public.vehicles DROP CONSTRAINT IF EXISTS vehicles_lifecycle_status_check;
ALTER TABLE public.vehicles
  DROP COLUMN IF EXISTS retired_note,
  DROP COLUMN IF EXISTS retired_at,
  DROP COLUMN IF EXISTS lifecycle_status;

COMMIT;
