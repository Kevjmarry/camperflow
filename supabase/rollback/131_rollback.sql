-- Rollback for migration 131: restore guest_push_booking exactly as migration 127 defined it.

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
    AND b.return_at > now()
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.guest_push_booking(text, uuid) FROM PUBLIC, anon, authenticated;

COMMIT;
