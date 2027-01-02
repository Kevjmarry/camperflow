-- Rollback 248: restores the live definitions read on 2027-01-01.
-- The can_handover switch-off (section 0) is not undone: tick people again on the team page.

BEGIN;

ALTER TABLE public.staff_profiles ALTER COLUMN can_handover SET DEFAULT true;

-- base tables
DROP POLICY IF EXISTS bookings_managers_select ON public.bookings;
CREATE POLICY bookings_staff_readonly ON public.bookings
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM staff_profiles sp
                  WHERE sp.auth_user_id = (SELECT auth.uid()) AND sp.company_id = bookings.company_id
                    AND (sp.can_clean = true OR sp.can_mechanical = true OR sp.can_manage = true)));

DROP POLICY IF EXISTS booking_requests_select ON public.booking_requests;
CREATE POLICY booking_requests_select ON public.booking_requests
  FOR SELECT TO authenticated
  USING (company_id = current_staff_company_id());

DROP POLICY IF EXISTS "Staff read own company renters" ON public.booking_renters;
DROP POLICY IF EXISTS "Staff add own company renters"  ON public.booking_renters;
DROP POLICY IF EXISTS "Staff edit own company renters" ON public.booking_renters;
CREATE POLICY "Staff read own company renters" ON public.booking_renters
  FOR SELECT TO authenticated USING (company_id = current_staff_company_id());
CREATE POLICY "Staff add own company renters" ON public.booking_renters
  FOR INSERT TO authenticated
  WITH CHECK (company_id = current_staff_company_id() AND EXISTS (SELECT 1 FROM bookings b
               WHERE b.id = booking_renters.booking_id AND b.company_id = booking_renters.company_id));
CREATE POLICY "Staff edit own company renters" ON public.booking_renters
  FOR UPDATE TO authenticated
  USING (company_id = current_staff_company_id()) WITH CHECK (company_id = current_staff_company_id());

DROP POLICY IF EXISTS "Staff read own company drivers"   ON public.booking_drivers;
DROP POLICY IF EXISTS "Staff add own company drivers"    ON public.booking_drivers;
DROP POLICY IF EXISTS "Staff edit own company drivers"   ON public.booking_drivers;
DROP POLICY IF EXISTS "Staff delete own company drivers" ON public.booking_drivers;
CREATE POLICY "Staff read own company drivers" ON public.booking_drivers
  FOR SELECT TO authenticated USING (company_id = current_staff_company_id());
CREATE POLICY "Staff add own company drivers" ON public.booking_drivers
  FOR INSERT TO authenticated
  WITH CHECK (company_id = current_staff_company_id() AND EXISTS (SELECT 1 FROM bookings b
               WHERE b.id = booking_drivers.booking_id AND b.company_id = booking_drivers.company_id));
CREATE POLICY "Staff edit own company drivers" ON public.booking_drivers
  FOR UPDATE TO authenticated
  USING (company_id = current_staff_company_id()) WITH CHECK (company_id = current_staff_company_id());
CREATE POLICY "Staff delete own company drivers" ON public.booking_drivers
  FOR DELETE TO authenticated USING (company_id = current_staff_company_id());

DROP POLICY IF EXISTS "Staff upload own company booking documents" ON storage.objects;
CREATE POLICY "Staff upload own company booking documents" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'booking-documents'
              AND (storage.foldername(name))[1] = (current_staff_company_id())::text
              AND EXISTS (SELECT 1 FROM bookings b
                           WHERE (b.id)::text = (storage.foldername(objects.name))[2]
                             AND b.company_id = current_staff_company_id()));

DROP POLICY IF EXISTS booking_extras_staff_insert ON public.booking_extras;
CREATE POLICY booking_extras_staff_insert ON public.booking_extras
  FOR INSERT TO authenticated
  WITH CHECK (company_id = current_staff_company_id() AND EXISTS (SELECT 1 FROM bookings b
               WHERE b.id = booking_extras.booking_id AND b.company_id = booking_extras.company_id));
DROP POLICY IF EXISTS booking_extras_staff_update ON public.booking_extras;
CREATE POLICY booking_extras_staff_update ON public.booking_extras
  FOR UPDATE TO authenticated
  USING (company_id = current_staff_company_id())
  WITH CHECK (company_id = current_staff_company_id() AND EXISTS (SELECT 1 FROM bookings b
               WHERE b.id = booking_extras.booking_id AND b.company_id = booking_extras.company_id));

-- functions back to their live definitions
CREATE OR REPLACE FUNCTION public.patch_booking_staff_meta(p_booking_id uuid, p_key text, p_value jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
  UPDATE public.bookings
  SET    staff_metadata = CASE
           WHEN p_value IS NULL OR p_value = 'null'::jsonb
             THEN COALESCE(staff_metadata, '{}'::jsonb) - p_key
           ELSE COALESCE(staff_metadata, '{}'::jsonb) || jsonb_build_object(p_key, p_value)
         END
  WHERE  id = p_booking_id
    AND  company_id = public.current_staff_company_id()
  RETURNING staff_metadata;
$function$;

CREATE OR REPLACE FUNCTION public.patch_booking_staff_meta_keys(p_booking_id uuid, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
  UPDATE public.bookings
  SET    staff_metadata =
           (COALESCE(staff_metadata, '{}'::jsonb)
              - COALESCE(ARRAY(SELECT e.key FROM jsonb_each(p_patch) e WHERE e.value = 'null'::jsonb), '{}'::text[]))
           || COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(p_patch) e WHERE e.value <> 'null'::jsonb), '{}'::jsonb)
  WHERE  id = p_booking_id
    AND  company_id = public.current_staff_company_id()
    AND  jsonb_typeof(p_patch) = 'object'
  RETURNING staff_metadata;
$function$;

CREATE OR REPLACE FUNCTION public.get_staff_booking_redacted(p_booking_id uuid)
 RETURNS TABLE(id uuid, company_id uuid, status text, pickup_at timestamp with time zone, return_at timestamp with time zone, vehicle_id uuid, notes text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.id, b.company_id, b.status::text, b.pickup_at, b.return_at, b.vehicle_id, b.notes
  from public.bookings b
  where b.id = p_booking_id
    and b.company_id = public.get_staff_company_id()
    and exists (
      select 1 from public.staff_profiles sp
      where sp.auth_user_id = auth.uid() and sp.active is true and sp.company_id = b.company_id
        and (sp.can_clean = true or sp.can_mechanical = true or sp.can_manage = true)
    );
$function$;

CREATE OR REPLACE FUNCTION public.list_staff_bookings_redacted()
 RETURNS TABLE(id uuid, company_id uuid, status text, pickup_at timestamp with time zone, return_at timestamp with time zone, vehicle_id uuid, notes text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select b.id, b.company_id, b.status::text, b.pickup_at, b.return_at, b.vehicle_id, b.notes
  from public.bookings b
  where b.company_id = public.get_staff_company_id()
    and exists (
      select 1 from public.staff_profiles sp
      where sp.auth_user_id = auth.uid() and sp.active is true and sp.company_id = b.company_id
        and (sp.can_clean = true or sp.can_mechanical = true or sp.can_manage = true)
    )
  order by b.pickup_at desc;
$function$;

DROP FUNCTION IF EXISTS public.booking_deposit_request(uuid);
DROP FUNCTION IF EXISTS public.staff_booking_folder_ok(text);
DROP FUNCTION IF EXISTS public.staff_booking_requests();
DROP FUNCTION IF EXISTS public.staff_booking_advance(uuid, text);
DROP FUNCTION IF EXISTS public.staff_ops_bookings();
DROP FUNCTION IF EXISTS public.staff_bookings();
DROP FUNCTION IF EXISTS public.staff_booking_in_company(uuid, uuid);
DROP FUNCTION IF EXISTS public.current_staff_sees_guests();

COMMIT;
