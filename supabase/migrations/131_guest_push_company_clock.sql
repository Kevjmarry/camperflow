-- Migration 131: guest push lookup follows the company clock
--
-- guest_push_booking (migration 127) treated a trip as over when return_at <= now(). Every other
-- date rule in the app, including the guest reminder queue in 127, uses get_company_now(company),
-- which equals now() for real companies and the frozen demo date for demo companies. With the two
-- clocks disagreeing, a demo trip could be "upcoming" for the reminders but "over" for registering
-- the guest's phone. Same function, same signature and grants; only now() changes.
--
-- Rollback: supabase/rollback/131_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.guest_push_booking(p_code text, p_token uuid)
RETURNS TABLE (booking_id uuid, company_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.id, b.company_id
  FROM public.bookings b
  WHERE p_code IS NOT NULL AND p_token IS NOT NULL
    AND b.booking_number = p_code
    AND b.guest_access_token = p_token
    AND b.status IN ('confirmed','on_rent')
    AND b.return_at > public.get_company_now(b.company_id)
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.guest_push_booking(text, uuid) FROM PUBLIC, anon, authenticated;

COMMIT;
