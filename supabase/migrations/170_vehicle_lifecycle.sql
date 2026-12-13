-- 170: vehicle lifecycle (Active / Sold / Archived).
--
-- 1. vehicles gets lifecycle_status ('active' | 'sold' | 'archived', default 'active'),
--    retired_at (date) and retired_note (text, max 500). Additive; RLS is unchanged.
-- 2. Sold and archived vans drop out of the public widget and of compliance reminders.
--    The live definitions of five functions get one extra condition,
--    "AND v.lifecycle_status = 'active'", patched in place (same method as migration 141),
--    so nothing else in them changes:
--      get_widget_pricing, get_widget_request_options, submit_booking_request,
--      queue_compliance_pushes, get_webmaster_setup.
--    get_vehicle_ical is left as is: an old calendar feed of a sold van keeps working
--    (it only lists past bookings).
-- 3. A van that has bookings cannot be deleted from the app any more. Today the delete
--    silently cuts the van off its bookings (bookings.vehicle_id is ON DELETE SET NULL).
--    The guard only applies to signed-in app users (current_user = 'authenticated'):
--    demo_restore and the account cleanup run as the function owner and are unaffected.
-- No service-role key.

BEGIN;

-- 1. Columns
ALTER TABLE public.vehicles
  ADD COLUMN IF NOT EXISTS lifecycle_status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS retired_at date,
  ADD COLUMN IF NOT EXISTS retired_note text;

ALTER TABLE public.vehicles DROP CONSTRAINT IF EXISTS vehicles_lifecycle_status_check;
ALTER TABLE public.vehicles
  ADD CONSTRAINT vehicles_lifecycle_status_check
  CHECK (lifecycle_status IN ('active', 'sold', 'archived'));

ALTER TABLE public.vehicles DROP CONSTRAINT IF EXISTS vehicles_retired_note_length;
ALTER TABLE public.vehicles
  ADD CONSTRAINT vehicles_retired_note_length
  CHECK (retired_note IS NULL OR char_length(retired_note) <= 500);

CREATE INDEX IF NOT EXISTS vehicles_company_lifecycle_idx
  ON public.vehicles (company_id, lifecycle_status);

COMMENT ON COLUMN public.vehicles.lifecycle_status IS
  'active | sold | archived. Only active vans are bookable, shown in the widget, Operations and reminders, and counted for the plan.';

-- 2. Patch the live functions: one extra condition each, exactly one match required.
DO $$
DECLARE
  item record;
  fn   oid;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('get_widget_pricing',
       'JOIN\s+cs\s+ON\s+v\.company_id\s*=\s*cs\.id',
       'JOIN cs ON v.company_id = cs.id AND v.lifecycle_status = ''active'''),
      ('get_widget_request_options',
       'JOIN\s+cs\s+ON\s+v\.company_id\s*=\s*cs\.id',
       'JOIN cs ON v.company_id = cs.id AND v.lifecycle_status = ''active'''),
      ('submit_booking_request',
       'v\.id\s*=\s*p_vehicle_id\s+AND\s+v\.company_id\s*=\s*p_company_id',
       'v.id = p_vehicle_id AND v.company_id = p_company_id AND v.lifecycle_status = ''active'''),
      ('queue_compliance_pushes',
       'JOIN\s+public\.vehicles\s+v\s+ON\s+v\.company_id\s*=\s*co\.company_id',
       'JOIN public.vehicles v ON v.company_id = co.company_id AND v.lifecycle_status = ''active'''),
      ('get_webmaster_setup',
       'WHERE\s+v\.company_id\s*=\s*c\.id',
       'WHERE v.company_id = c.id AND v.lifecycle_status = ''active''')
    ) AS t(fname, pat, rep)
  LOOP
    SELECT count(*) INTO n FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = item.fname;
    IF n <> 1 THEN
      RAISE EXCEPTION '%: expected exactly one function with this name, found %', item.fname, n;
    END IF;
    SELECT p.oid INTO fn FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = item.fname;
    def := pg_get_functiondef(fn);
    IF position('lifecycle_status' IN def) > 0 THEN
      RAISE EXCEPTION '%: already mentions lifecycle_status, the live definition differs', item.fname;
    END IF;
    IF (SELECT count(*) FROM regexp_matches(def, item.pat, 'g')) <> 1 THEN
      RAISE EXCEPTION '%: expected exactly one vehicle condition, the live definition differs', item.fname;
    END IF;
    EXECUTE regexp_replace(def, item.pat, item.rep);
  END LOOP;
END
$$;

-- 3. Delete guard: an app user cannot delete a van that has bookings.
CREATE OR REPLACE FUNCTION public.vehicles_block_delete_with_bookings()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.bookings b WHERE b.vehicle_id = OLD.id) THEN
    RAISE EXCEPTION 'vehicle_has_bookings'
      USING HINT = 'Mark the vehicle as sold or archived instead.', ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END
$$;

REVOKE ALL ON FUNCTION public.vehicles_block_delete_with_bookings() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS vehicles_block_delete_with_bookings ON public.vehicles;
CREATE TRIGGER vehicles_block_delete_with_bookings
  BEFORE DELETE ON public.vehicles
  FOR EACH ROW
  WHEN (current_user = 'authenticated')
  EXECUTE FUNCTION public.vehicles_block_delete_with_bookings();

COMMIT;
