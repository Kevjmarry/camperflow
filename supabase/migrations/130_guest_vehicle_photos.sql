-- Migration 130: guests add their own vehicle photos at pickup and return (contracts Phase 4 D3)
--
-- 1. company_settings.guest_vehicle_photos_enabled: the company asks guests for vehicle photos
--    (off by default). Not granted to anon: guests learn it from get_guest_reports().
-- 2. guest_reports gets two kinds, one report each per booking, 2 to 8 photos and an optional note:
--      pickup_photos  from the start of the pickup day (company time zone) until 24 h after pickup
--      return_photos  from the start of the return day until 24 h after the return time
--    Stored as 'handled' (a record, not a request), no staff push. Guests can't change them.
-- 3. Photos use the private bucket and single-use tickets from migration 123. Replaced, from their
--    latest definitions: guest_report_window_open and guest_photo_ticket (124), get_guest_reports
--    and guest_submit_report (123), push_on_guest_report (126). Other kinds behave as before.
--
-- No service-role key. Rollback: supabase/rollback/130_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN guest_vehicle_photos_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.guest_reports DROP CONSTRAINT guest_reports_kind_check;
ALTER TABLE public.guest_reports ADD CONSTRAINT guest_reports_kind_check
  CHECK (kind IN ('problem', 'self_return', 'lost_item', 'pickup_photos', 'return_photos'));
CREATE UNIQUE INDEX guest_reports_one_vehicle_photos
  ON public.guest_reports (booking_id, kind) WHERE kind IN ('pickup_photos', 'return_photos');

-- ── Time windows: 124 + pickup_photos / return_photos ───────────────────────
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
    WHEN 'trip_photo' THEN p_status IN ('on_rent', 'completed')
                        AND now() <= p_return + interval '60 days'
    WHEN 'pickup_photos' THEN p_status IN ('confirmed', 'on_rent')
                        AND now() >= ((p_pickup AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND now() <= p_pickup + interval '24 hours'
    WHEN 'return_photos' THEN p_status IN ('on_rent', 'completed')
                        AND now() >= ((p_return AT TIME ZONE p_tz)::date)::timestamp AT TIME ZONE p_tz
                        AND now() <= p_return + interval '24 hours'
    ELSE false END
$$;
REVOKE ALL ON FUNCTION public.guest_report_window_open(text, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;

-- ── Upload tickets: 124 + vehicle photos (company switch, once per booking) ──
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
  v_max := CASE p_kind WHEN 'problem' THEN 6 WHEN 'self_return' THEN 8 WHEN 'lost_item' THEN 2 WHEN 'trip_photo' THEN 10
                  WHEN 'pickup_photos' THEN 8 WHEN 'return_photos' THEN 8 END;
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
  IF p_kind = 'trip_photo' THEN
    IF NOT coalesce((SELECT s.guest_trip_photos_enabled FROM public.company_settings s WHERE s.id = v_b.company_id), false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'disabled');
    END IF;
    IF (SELECT count(*) FROM public.guest_trip_photos p WHERE p.booking_id = v_b.id) + p_count > 10 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_many');
    END IF;
  END IF;
  IF p_kind IN ('pickup_photos', 'return_photos') THEN
    IF NOT coalesce((SELECT s.guest_vehicle_photos_enabled FROM public.company_settings s WHERE s.id = v_b.company_id), false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'disabled');
    END IF;
    IF EXISTS (SELECT 1 FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = p_kind) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'already_sent');
    END IF;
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

-- ── What the guest sees: 123 + pickup_photos_open / return_photos_open ─────
CREATE OR REPLACE FUNCTION public.get_guest_reports(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b    record;
  v_s    record;
  v_tz   text;
  v_self boolean;
  v_veh  boolean;
BEGIN
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_tz := coalesce(public.company_tz(v_b.company_id), 'UTC');
  SELECT s.contact_phone, s.guest_self_return_enabled, s.guest_self_return_instructions, s.guest_vehicle_photos_enabled INTO v_s
    FROM public.company_settings s WHERE s.id = v_b.company_id;
  v_self := coalesce(v_s.guest_self_return_enabled, false)
            AND coalesce(btrim(v_s.guest_self_return_instructions), '') <> ''
            AND public.guest_report_window_open('self_return', v_b.status, v_b.pickup_at, v_b.return_at, v_tz)
            AND NOT EXISTS (SELECT 1 FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = 'self_return');

  v_veh := coalesce(v_s.guest_vehicle_photos_enabled, false);

  RETURN jsonb_build_object(
    'phone', v_s.contact_phone,
    'pickup_photos_open', v_veh
        AND public.guest_report_window_open('pickup_photos', v_b.status, v_b.pickup_at, v_b.return_at, v_tz)
        AND NOT EXISTS (SELECT 1 FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = 'pickup_photos'),
    'return_photos_open', v_veh
        AND public.guest_report_window_open('return_photos', v_b.status, v_b.pickup_at, v_b.return_at, v_tz)
        AND NOT EXISTS (SELECT 1 FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = 'return_photos'),
    'problem_open', public.guest_report_window_open('problem', v_b.status, v_b.pickup_at, v_b.return_at, v_tz),
    'lost_open', public.guest_report_window_open('lost_item', v_b.status, v_b.pickup_at, v_b.return_at, v_tz),
    'self_return_open', v_self,
    'self_return_instructions', CASE WHEN v_self THEN v_s.guest_self_return_instructions END,
    'reports', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', r.id, 'kind', r.kind, 'status', r.status, 'created_at', r.created_at,
               'details', r.details, 'photo_count', cardinality(r.photos),
               'staff_reply', r.staff_reply, 'handled_at', r.handled_at)
             ORDER BY r.created_at DESC)
        FROM public.guest_reports r
       WHERE r.booking_id = v_b.id AND r.company_id = v_b.company_id), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.get_guest_reports(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_reports(text, uuid) TO anon, authenticated;

-- ── The guest sends a report: 123 + vehicle photos ───────────────────────────
CREATE OR REPLACE FUNCTION public.guest_submit_report(p_code text, p_token uuid, p_kind text, p_details jsonb, p_photos text[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b       record;
  v_tz      text;
  v_photos  text[] := coalesce(p_photos, '{}');
  v_details jsonb;
  v_text    text;
  v_where   text;
  v_note    text;
  v_km      bigint;
  v_id      uuid;
BEGIN
  IF coalesce(p_kind, '') NOT IN ('problem', 'self_return', 'lost_item', 'pickup_photos', 'return_photos') OR jsonb_typeof(coalesce(p_details, 'null'::jsonb)) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  v_tz := coalesce(public.company_tz(v_b.company_id), 'UTC');
  IF NOT public.guest_report_window_open(p_kind, v_b.status, v_b.pickup_at, v_b.return_at, v_tz) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'closed');
  END IF;

  -- Only the fields each kind has, checked; nothing else is stored.
  IF p_kind = 'problem' THEN
    v_text := btrim(coalesce(p_details->>'description', ''));
    IF coalesce(p_details->>'urgency', '') NOT IN ('can_drive', 'need_help') OR char_length(v_text) NOT BETWEEN 5 AND 2000
       OR cardinality(v_photos) > 6 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
    END IF;
    IF (SELECT count(*) FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = 'problem') >= 10 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_many');
    END IF;
    v_details := jsonb_build_object('urgency', p_details->>'urgency', 'description', v_text);
  ELSIF p_kind = 'self_return' THEN
    IF NOT EXISTS (SELECT 1 FROM public.company_settings s WHERE s.id = v_b.company_id AND s.guest_self_return_enabled
                     AND coalesce(btrim(s.guest_self_return_instructions), '') <> '') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'closed');
    END IF;
    IF EXISTS (SELECT 1 FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = 'self_return') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'already_sent');
    END IF;
    v_note := btrim(coalesce(p_details->>'note', ''));
    IF coalesce(p_details->>'km', '') !~ '^[0-9]{1,7}$'
       OR coalesce(p_details->>'fuel', '') NOT IN ('empty', 'quarter', 'half', 'three_quarters', 'full')
       OR coalesce(p_details->>'keys_in_box', '') <> 'true' OR char_length(v_note) > 1000
       OR cardinality(v_photos) NOT BETWEEN 4 AND 8 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
    END IF;
    v_km := (p_details->>'km')::bigint;
    v_details := jsonb_build_object('km', v_km, 'fuel', p_details->>'fuel', 'keys_in_box', true, 'note', nullif(v_note, ''));
  ELSIF p_kind IN ('pickup_photos', 'return_photos') THEN
    IF NOT coalesce((SELECT s.guest_vehicle_photos_enabled FROM public.company_settings s WHERE s.id = v_b.company_id), false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'closed');
    END IF;
    IF EXISTS (SELECT 1 FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = p_kind) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'already_sent');
    END IF;
    v_note := btrim(coalesce(p_details->>'note', ''));
    IF char_length(v_note) > 500 OR cardinality(v_photos) NOT BETWEEN 2 AND 8 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
    END IF;
    v_details := jsonb_build_object('note', nullif(v_note, ''));
  ELSE
    v_text := btrim(coalesce(p_details->>'description', ''));
    v_where := btrim(coalesce(p_details->>'where', ''));
    IF char_length(v_text) NOT BETWEEN 3 AND 1000 OR char_length(v_where) > 200 OR cardinality(v_photos) > 2 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
    END IF;
    IF (SELECT count(*) FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = 'lost_item') >= 5 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_many');
    END IF;
    v_details := jsonb_build_object('description', v_text, 'where', nullif(v_where, ''));
  END IF;

  -- Every photo: a ticket for this booking and kind, and the file is really there.
  IF (SELECT count(DISTINCT p) FROM unnest(v_photos) p) <> cardinality(v_photos) OR EXISTS (
       SELECT 1 FROM unnest(v_photos) p
        WHERE NOT EXISTS (SELECT 1 FROM public.guest_photo_tickets t
                           WHERE t.path = p AND t.booking_id = v_b.id AND t.company_id = v_b.company_id AND t.kind = p_kind)
           OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'guest-report-photos' AND o.name = p)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'photos');
  END IF;

  -- Vehicle photos are a record, not a request: stored as handled, so they don't wait in the inbox.
  INSERT INTO public.guest_reports (company_id, booking_id, kind, details, photos, status)
  VALUES (v_b.company_id, v_b.id, p_kind, v_details, v_photos,
          CASE WHEN p_kind IN ('pickup_photos', 'return_photos') THEN 'handled' ELSE 'open' END)
  RETURNING id INTO v_id;
  DELETE FROM public.guest_photo_tickets WHERE path = ANY (v_photos);
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_submit_report(text, uuid, text, jsonb, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_submit_report(text, uuid, text, jsonb, text[]) TO anon, authenticated;

-- ── Staff push on a guest report: 126, except vehicle photos ────────────────
CREATE OR REPLACE FUNCTION public.push_on_guest_report()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
BEGIN
  -- Vehicle photos from the guest (migration 130) are a record, not something to act on: no push.
  IF NEW.kind IN ('pickup_photos', 'return_photos') THEN
    RETURN NULL;
  END IF;
  BEGIN
    SELECT b.booking_number, b.customer_name,
           (SELECT v.name FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id = b.company_id) AS vehicle_name
    INTO v_b
    FROM public.bookings b
    WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF public.push_enqueue(
         NEW.company_id, 'guest_report', 'guest_report:' || NEW.id,
         jsonb_build_object(
           'report_id', NEW.id,
           'kind', NEW.kind,
           'urgency', NEW.details->>'urgency',
           'booking_id', NEW.booking_id,
           'booking_number', v_b.booking_number,
           'customer_name', v_b.customer_name,
           'vehicle_name', v_b.vehicle_name,
           'path', '/staff/bookings/' || NEW.booking_id
         )) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_guest_report failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_guest_report() FROM PUBLIC, anon, authenticated;

COMMIT;
