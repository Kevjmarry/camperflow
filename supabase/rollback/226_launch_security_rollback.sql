-- Rollback for migration 226 (launch security). Restores the live definitions of the staff
-- helpers (039, 093, 102, 114, 159) and the redacted booking lists (136), and drops the unique
-- index on companies.stripe_connect_account_id.

BEGIN;

DROP INDEX IF EXISTS public.companies_stripe_connect_account_id_key;

-- current_staff_company_id: as in 039_fix_checklist_instance_items_rls.sql.
CREATE OR REPLACE FUNCTION public.current_staff_company_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT company_id
  FROM   public.staff_profiles
  WHERE  auth_user_id = auth.uid()
  LIMIT  1
$$;

-- current_staff_can_manage: as in 093_booking_rates_and_seasons.sql.
CREATE OR REPLACE FUNCTION public.current_staff_can_manage()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM   public.staff_profiles
    WHERE  auth_user_id = auth.uid()
      AND  (role = 'admin' OR can_manage = true)
  )
$$;

-- current_staff_profile_id: as in 102_push_notifications.sql.
CREATE OR REPLACE FUNCTION public.current_staff_profile_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT profile_id FROM public.staff_profiles WHERE auth_user_id = auth.uid() LIMIT 1
$$;

-- current_staff_can_override_prices: as in 114_booking_extras.sql.
CREATE OR REPLACE FUNCTION public.current_staff_can_override_prices()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.staff_profiles
     WHERE auth_user_id = auth.uid()
       AND (role = 'admin' OR can_manage = true OR can_override_prices = true)
  )
$$;

-- webmaster_manager_company: as in 159_webmaster_links.sql.
CREATE OR REPLACE FUNCTION public.webmaster_manager_company()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT sp.company_id
    FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid()
     AND (sp.role = 'admin' OR sp.can_manage = true)
   LIMIT 1
$$;

-- get_staff_booking_redacted: as in 136_user_metadata_policies_and_redacted_bookings.sql.
CREATE OR REPLACE FUNCTION public.get_staff_booking_redacted(p_booking_id uuid)
 RETURNS TABLE(id uuid, company_id uuid, status text, pickup_at timestamp with time zone, return_at timestamp with time zone, vehicle_id uuid, notes text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    b.id,
    b.company_id,
    b.status::text,
    b.pickup_at,
    b.return_at,
    b.vehicle_id,
    b.notes
  from public.bookings b
  where b.id = p_booking_id
    and b.company_id = public.get_staff_company_id()
    and exists (
      select 1
      from public.staff_profiles sp
      where sp.auth_user_id = auth.uid()
        and sp.company_id = b.company_id
        and (sp.can_clean = true or sp.can_mechanical = true or sp.can_manage = true)
    );
$function$;

-- list_staff_bookings_redacted: as in 136_user_metadata_policies_and_redacted_bookings.sql.
CREATE OR REPLACE FUNCTION public.list_staff_bookings_redacted()
 RETURNS TABLE(id uuid, company_id uuid, status text, pickup_at timestamp with time zone, return_at timestamp with time zone, vehicle_id uuid, notes text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    b.id,
    b.company_id,
    b.status::text,
    b.pickup_at,
    b.return_at,
    b.vehicle_id,
    b.notes
  from public.bookings b
  where b.company_id = public.get_staff_company_id()
    and exists (
      select 1
      from public.staff_profiles sp
      where sp.auth_user_id = auth.uid()
        and sp.company_id = b.company_id
        and (sp.can_clean = true or sp.can_mechanical = true or sp.can_manage = true)
    )
  order by b.pickup_at desc;
$function$;

-- current_staff_company_id() keeps its live grants (CREATE OR REPLACE keeps them; 039 set none).
REVOKE ALL ON FUNCTION public.current_staff_can_manage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_can_manage() TO authenticated;
REVOKE ALL ON FUNCTION public.current_staff_profile_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_profile_id() TO authenticated;
REVOKE ALL ON FUNCTION public.current_staff_can_override_prices() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_can_override_prices() TO authenticated;
REVOKE ALL ON FUNCTION public.webmaster_manager_company() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_staff_booking_redacted(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_staff_bookings_redacted() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_staff_booking_redacted(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_staff_bookings_redacted() TO authenticated;

COMMIT;
