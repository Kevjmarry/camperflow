-- 149: change ONE key of bookings.staff_metadata in a single statement.
-- The checklist screen used to read the whole object and write it back, so two devices
-- saving in the same moment could overwrite each other's key. The merge now happens in
-- the database: other keys are never touched.
--
-- SECURITY INVOKER: the caller's RLS on bookings still applies, and the WHERE clause
-- also limits it to the caller's own company. The 080 evidence-photo trigger still runs.
-- p_value NULL removes the key (same as the old client code writing `undefined`).
-- Returns the booking's new staff_metadata, or NULL when no row was changed.

CREATE OR REPLACE FUNCTION public.patch_booking_staff_meta(
  p_booking_id uuid,
  p_key        text,
  p_value      jsonb
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  UPDATE public.bookings
  SET    staff_metadata = CASE
           WHEN p_value IS NULL OR p_value = 'null'::jsonb
             THEN COALESCE(staff_metadata, '{}'::jsonb) - p_key
           ELSE COALESCE(staff_metadata, '{}'::jsonb) || jsonb_build_object(p_key, p_value)
         END
  WHERE  id = p_booking_id
    AND  company_id = public.current_staff_company_id()
  RETURNING staff_metadata;
$$;

REVOKE EXECUTE ON FUNCTION public.patch_booking_staff_meta(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.patch_booking_staff_meta(uuid, text, jsonb) TO authenticated;
