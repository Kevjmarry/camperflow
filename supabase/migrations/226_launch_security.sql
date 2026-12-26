-- 226: launch security (Kevin 2026-12-26, pre-launch security pass).
--
-- 1. Deactivated staff lose database access at once. The helpers every RLS policy and staff
--    function uses (current_staff_company_id, current_staff_can_manage, current_staff_profile_id,
--    current_staff_can_override_prices, webmaster_manager_company) and the two redacted booking
--    lists found the caller's staff profile by login only, so a member switched off on the Team
--    page kept full access with a session that was still valid (or by signing in to the API
--    directly). They now also require staff_profiles.active, as payment_staff() (161) and the
--    availability functions (177) already do. Same signatures, SECURITY DEFINER, search_path and
--    grants; NULL counts as not active (the login page already refuses anything but true).
--
-- 2. A Stripe Connect account belongs to one company only: a partial unique index on
--    companies.stripe_connect_account_id. Before, a manager could store another company's account
--    id through set_company_connect(), and the Connect webhook (which finds the company by that id)
--    would then find two rows and stop confirming the real owner's card payments.
--    set_company_connect() keeps its grant: the app's /api/staff/payments/connect route calls it
--    with the manager's own session, always with an account Stripe has just created for them.
--
-- PRE-CHECK (run first; each must return no rows):
--   -- staff with a login whose active flag is not true (they lose access with this migration)
--   SELECT profile_id, company_id, name, email, active FROM public.staff_profiles
--    WHERE auth_user_id IS NOT NULL AND active IS NOT TRUE;
--   -- the same Connect account stored on two companies (the index can't be built then)
--   SELECT stripe_connect_account_id, array_agg(id) FROM public.companies
--    WHERE stripe_connect_account_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
--
-- Not changed here (not defined in any migration, so no known live definition to restore):
-- current_user_can_manage_staff() and get_staff_company_id(). The staff profile lock trigger (115)
-- pairs current_user_can_manage_staff() with current_staff_company_id(), so it is covered; the
-- redacted lists pair get_staff_company_id() with their own staff check, fixed below.
--
-- Rollback: supabase/rollback/226_launch_security_rollback.sql

BEGIN;

-- current_staff_company_id: live definition from 039_fix_checklist_instance_items_rls.sql, plus the active filter.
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
    AND  active IS TRUE
  LIMIT  1
$$;

-- current_staff_can_manage: live definition from 093_booking_rates_and_seasons.sql, plus the active filter.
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
      AND  active IS TRUE
      AND  (role = 'admin' OR can_manage = true)
  )
$$;

-- current_staff_profile_id: live definition from 102_push_notifications.sql, plus the active filter.
CREATE OR REPLACE FUNCTION public.current_staff_profile_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT profile_id FROM public.staff_profiles WHERE auth_user_id = auth.uid() AND active IS TRUE LIMIT 1
$$;

-- current_staff_can_override_prices: live definition from 114_booking_extras.sql, plus the active filter.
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
       AND active IS TRUE
       AND (role = 'admin' OR can_manage = true OR can_override_prices = true)
  )
$$;

-- webmaster_manager_company: live definition from 159_webmaster_links.sql, plus the active filter.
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
     AND sp.active IS TRUE
     AND (sp.role = 'admin' OR sp.can_manage = true)
   LIMIT 1
$$;

-- get_staff_booking_redacted: live definition from 136_user_metadata_policies_and_redacted_bookings.sql, plus the active filter.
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
        and sp.active is true
        and sp.company_id = b.company_id
        and (sp.can_clean = true or sp.can_mechanical = true or sp.can_manage = true)
    );
$function$;

-- list_staff_bookings_redacted: live definition from 136_user_metadata_policies_and_redacted_bookings.sql, plus the active filter.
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
        and sp.active is true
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

-- 2. One company per Stripe Connect account.
CREATE UNIQUE INDEX IF NOT EXISTS companies_stripe_connect_account_id_key
  ON public.companies (stripe_connect_account_id)
  WHERE stripe_connect_account_id IS NOT NULL;

COMMIT;
