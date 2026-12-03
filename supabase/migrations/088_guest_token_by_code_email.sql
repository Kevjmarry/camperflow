-- Migration 088: guests without their link can get in with booking number + email
--
-- Since 086/087 a guest booking opens only with the secret token from the guest link / QR.
-- The start page ("Guest Access") only asked for the booking number, so it no longer worked.
-- This adds get_guest_access_token(p_code, p_email): when the booking number AND the
-- booking's customer email match (case and surrounding spaces ignored), it returns that
-- booking's guest_access_token; otherwise nothing. It returns no other booking data.
-- Bookings without an email on file never match (those guests use their link).
--
-- ADD ONLY: nothing existing changes.
-- Rollback: supabase/rollback/088_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.get_guest_access_token(p_code text, p_email text)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT b.guest_access_token
  FROM public.bookings b
  WHERE b.booking_number = btrim(p_code)
    AND NULLIF(btrim(p_email), '') IS NOT NULL
    AND NULLIF(btrim(b.customer_email), '') IS NOT NULL
    AND lower(btrim(b.customer_email)) = lower(btrim(p_email))
  ORDER BY b.created_at DESC
  LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public.get_guest_access_token(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_access_token(text, text) TO anon, authenticated, service_role;

COMMIT;
