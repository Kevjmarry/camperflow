-- Rollback for migration 215: back to the fixed 48-hour hold. instant_fallback as in 190.
BEGIN;

DROP TRIGGER IF EXISTS trg_booking_requests_set_hold ON public.booking_requests;
DROP FUNCTION IF EXISTS public.booking_requests_set_hold();

CREATE OR REPLACE FUNCTION public.instant_fallback(p_request_id uuid, p_token uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL THEN RETURN false; END IF;
  UPDATE public.booking_requests
     SET instant = false, instant_total = NULL, instant_amount = NULL,
         expires_at = greatest(expires_at, created_at + interval '48 hours'), updated_at = now()
   WHERE id = p_request_id AND notify_token = p_token
     AND status = 'pending' AND instant AND instant_paid_at IS NULL
     AND created_at > now() - interval '10 minutes';
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.instant_fallback(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instant_fallback(uuid, uuid) TO anon, authenticated;

REVOKE SELECT (request_hold_hours) ON public.company_settings FROM anon;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS request_hold_hours;

COMMIT;
