-- Migration 136: security audit 2026-12-06, part 2. Live definitions checked first (pg_policies,
-- pg_get_functiondef, 2026-12-06).
--
-- 1. company_settings_staff_delete / _insert and rentals_staff_* used is_staff_user() and
--    get_user_company_id(), which read user_metadata.company_id: any logged-in user can set that
--    on their own account and so delete another company's settings. The app never inserts or
--    deletes company_settings with a staff login (sign-up and demo reset use the server), and the
--    rentals table is not used by the app, so these policies are dropped (RLS then refuses).
--    Reading/updating company_settings keeps its existing staff_profiles-based policies.
-- 2. get_user_company_id() / is_staff_user(): no longer callable by anon or authenticated (no
--    policy uses them after 1; the app never calls them). Pinned search_path.
-- 3. list_staff_bookings_redacted() / get_staff_booking_redacted() matched staff_profiles.id to the
--    login, which holds for only 3 of 13 staff logins, so most cleaners/mechanics saw no bookings.
--    Now matched on auth_user_id like everywhere else. Not callable by anon.
-- Rollback: supabase/rollback/136_rollback.sql

BEGIN;

-- ── 1. Policies that trusted user_metadata.company_id ────────────────────────
DROP POLICY IF EXISTS company_settings_staff_delete ON public.company_settings;
DROP POLICY IF EXISTS company_settings_staff_insert ON public.company_settings;
DROP POLICY IF EXISTS rentals_staff_select ON public.rentals;
DROP POLICY IF EXISTS rentals_staff_insert ON public.rentals;
DROP POLICY IF EXISTS rentals_staff_update ON public.rentals;
DROP POLICY IF EXISTS rentals_staff_delete ON public.rentals;

-- ── 2. The two user_metadata helpers ─────────────────────────────────────────
ALTER FUNCTION public.get_user_company_id() SET search_path = public;
ALTER FUNCTION public.is_staff_user() SET search_path = public;
REVOKE ALL ON FUNCTION public.get_user_company_id() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_staff_user() FROM PUBLIC, anon, authenticated;

-- ── 3. Redacted booking lists for cleaners / mechanics ───────────────────────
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

REVOKE ALL ON FUNCTION public.get_staff_booking_redacted(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_staff_bookings_redacted() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_staff_booking_redacted(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_staff_bookings_redacted() TO authenticated;

COMMIT;
