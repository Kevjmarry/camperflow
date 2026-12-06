-- Rollback for migration 124 (guest trip photos with marketing consent).
-- Drops what 124 added and puts guest_report_window_open() and guest_photo_ticket() back to their
-- live definitions from migration 123. Shared trip photos stay in the private bucket
-- guest-report-photos (Supabase doesn't allow deleting files with SQL); staff can no longer list
-- them once the table is gone.

BEGIN;

DROP FUNCTION IF EXISTS public.guest_withdraw_trip_photo_consent(text, uuid);
DROP FUNCTION IF EXISTS public.guest_add_trip_photos(text, uuid, text[], text, text);
DROP FUNCTION IF EXISTS public.get_guest_trip_photos(text, uuid);
DROP TABLE IF EXISTS public.guest_trip_photos;
DELETE FROM public.guest_photo_tickets WHERE kind = 'trip_photo';
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS guest_trip_photos_enabled;

-- 123 definitions
CREATE OR REPLACE FUNCTION public.guest_report_window_open(p_kind text, p_status text, p_pickup timestamptz, p_return timestamptz, p_tz text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_pickup IS NOT NULL AND p_return IS NOT NULL AND CASE p_kind
    WHEN 'problem' THEN p_status IN ('confirmed', 'on_rent', 'completed')
                        AND now() >= p_pickup - interval '1 day' AND now() <= p_return + interval '1 day'
    WHEN 'self_return' THEN p_status = 'on_rent'
                        AND now() >= ((p_return AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND now() <= p_return + interval '24 hours'
    WHEN 'lost_item' THEN p_status IN ('on_rent', 'completed')
                        AND now() >= ((p_return AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND now() <= p_return + interval '30 days'
    ELSE false END
$$;
REVOKE ALL ON FUNCTION public.guest_report_window_open(text, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guest_photo_ticket(p_code text, p_token uuid, p_kind text, p_count int)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b     record;
  v_tz    text;
  v_paths text[] := '{}';
  v_path  text;
  v_max   int;
BEGIN
  v_max := CASE p_kind WHEN 'problem' THEN 6 WHEN 'self_return' THEN 8 WHEN 'lost_item' THEN 2 END;
  IF v_max IS NULL OR p_count IS NULL OR p_count < 1 OR p_count > v_max THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  v_tz := coalesce(public.company_tz(v_b.company_id), 'UTC');
  IF NOT public.guest_report_window_open(p_kind, v_b.status, v_b.pickup_at, v_b.return_at, v_tz) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'closed');
  END IF;
  DELETE FROM public.guest_photo_tickets WHERE expires_at < now() - interval '1 day';
  -- At most 40 photo places per booking per hour.
  IF (SELECT count(*) FROM public.guest_photo_tickets t
       WHERE t.booking_id = v_b.id AND t.created_at > now() - interval '1 hour') + p_count > 40 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;
  FOR i IN 1..p_count LOOP
    v_path := v_b.company_id::text || '/' || v_b.id::text || '/' || p_kind || '/' || gen_random_uuid()::text || '.jpg';
    INSERT INTO public.guest_photo_tickets (path, company_id, booking_id, kind, expires_at)
    VALUES (v_path, v_b.company_id, v_b.id, p_kind, now() + interval '15 minutes');
    v_paths := v_paths || v_path;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'paths', to_jsonb(v_paths));
END;
$$;
REVOKE ALL ON FUNCTION public.guest_photo_ticket(text, uuid, text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_photo_ticket(text, uuid, text, int) TO anon, authenticated;

COMMIT;
