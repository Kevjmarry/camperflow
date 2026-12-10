-- 150: change SEVERAL keys of bookings.staff_metadata in one statement (sibling of 149).
-- The booking edit page used to write back a copy of the whole object taken when the page
-- opened, so checklist data saved meanwhile on another device was overwritten. It now
-- sends only the keys the form owns. Keys whose value is JSON null are removed.
--
-- SECURITY INVOKER: RLS on bookings applies, and the WHERE clause limits it to the
-- caller's own company. The 080 evidence-photo trigger still runs.
-- Returns the booking's new staff_metadata, or NULL when no row was changed.

CREATE OR REPLACE FUNCTION public.patch_booking_staff_meta_keys(
  p_booking_id uuid,
  p_patch      jsonb
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  UPDATE public.bookings
  SET    staff_metadata =
           (COALESCE(staff_metadata, '{}'::jsonb)
              - COALESCE(ARRAY(SELECT e.key FROM jsonb_each(p_patch) e WHERE e.value = 'null'::jsonb), '{}'::text[]))
           || COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(p_patch) e WHERE e.value <> 'null'::jsonb), '{}'::jsonb)
  WHERE  id = p_booking_id
    AND  company_id = public.current_staff_company_id()
    AND  jsonb_typeof(p_patch) = 'object'
  RETURNING staff_metadata;
$$;

REVOKE EXECUTE ON FUNCTION public.patch_booking_staff_meta_keys(uuid, jsonb) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.patch_booking_staff_meta_keys(uuid, jsonb) TO authenticated;
