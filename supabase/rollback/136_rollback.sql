-- Rollback for migration 136: restores the live definitions recorded on 2026-12-06.
-- Note: this re-opens the user_metadata holes (company_settings delete/insert, rentals) and the
-- staff_profiles.id match that hid bookings from most cleaners/mechanics.

BEGIN;

-- 1. Policies
CREATE POLICY company_settings_staff_delete ON public.company_settings FOR DELETE
  USING (is_staff_user() AND (id = get_user_company_id()));
CREATE POLICY company_settings_staff_insert ON public.company_settings FOR INSERT
  WITH CHECK (is_staff_user() AND (id = get_user_company_id()));
CREATE POLICY rentals_staff_select ON public.rentals FOR SELECT
  USING (is_staff_user() AND (company_id = get_user_company_id()));
CREATE POLICY rentals_staff_insert ON public.rentals FOR INSERT
  WITH CHECK (is_staff_user() AND (company_id = get_user_company_id()));
CREATE POLICY rentals_staff_update ON public.rentals FOR UPDATE
  USING (is_staff_user() AND (company_id = get_user_company_id()))
  WITH CHECK (is_staff_user() AND (company_id = get_user_company_id()));
CREATE POLICY rentals_staff_delete ON public.rentals FOR DELETE
  USING (is_staff_user() AND (company_id = get_user_company_id()));

-- 2. Helpers: grants and search_path as before
ALTER FUNCTION public.get_user_company_id() RESET search_path;
ALTER FUNCTION public.is_staff_user() RESET search_path;
GRANT EXECUTE ON FUNCTION public.get_user_company_id() TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_staff_user() TO PUBLIC, anon, authenticated;

-- 3. Redacted booking functions (sp.id = auth.uid())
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
      where sp.id = auth.uid()
        and sp.company_id = b.company_id
        and (sp.can_clean = true or sp.can_mechanical = true or sp.can_manage = true)
    );
$function$;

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
      where sp.id = auth.uid()
        and sp.company_id = b.company_id
        and (sp.can_clean = true or sp.can_mechanical = true or sp.can_manage = true)
    )
  order by b.pickup_at desc;
$function$;

GRANT EXECUTE ON FUNCTION public.get_staff_booking_redacted(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_staff_bookings_redacted() TO PUBLIC, anon;

COMMIT;
