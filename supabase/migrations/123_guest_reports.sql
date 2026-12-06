-- Migration 123: guest portal PR 5: report a problem, out-of-hours return, lost and found
--
-- 1. guest_reports: what guests send from their trip page, one row per report:
--      problem      during the trip: urgency, description, up to 6 photos
--      self_return  out-of-hours return: km, fuel, "keys are in the box", note, 4 to 8 photos
--      lost_item    after the trip: what and where, up to 2 photos
--    Guests can't change or delete a report once sent (it is evidence). Staff of the company read;
--    managers mark it handled (or found / not found) and reply through staff_handle_guest_report().
-- 2. company_settings.guest_self_return_enabled / guest_self_return_instructions: out-of-hours
--    return is offered only when switched on AND the company wrote key-box instructions. Not
--    granted to anon: guests get the instructions from get_guest_reports(), on return day only.
-- 3. Guest photos without a guest account and without the service-role key:
--      guest_photo_ticket(code, token, kind, count) hands out single paths for 15 minutes;
--      the private bucket guest-report-photos accepts an upload only at a ticketed path
--      (guest_photo_upload_allowed()); there is no update or delete policy for guests, so a file
--      can't be overwritten, and guests can't read any file back. Staff of the company read.
-- 4. get_guest_reports(code, token) / guest_submit_report(code, token, kind, details, photos):
--    main guest link only (the co-driver link gets nothing). Each kind has its time window:
--      problem      from the day before pickup until 1 day after the return time
--      self_return  camper picked up (on_rent), from the start of the return day (company time
--                   zone) until 24 hours after the return time; once per booking
--      lost_item    camper picked up or returned, from the start of the return day for 30 days
--
-- No service-role key. Rollback: supabase/rollback/123_rollback.sql

BEGIN;

-- ── 1. Reports ───────────────────────────────────────────────────────────────
CREATE TABLE public.guest_reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id   uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('problem', 'self_return', 'lost_item')),
  details      jsonb NOT NULL DEFAULT '{}'::jsonb,
  photos       text[] NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled', 'found', 'not_found')),
  staff_reply  text CHECK (staff_reply IS NULL OR char_length(staff_reply) <= 1000),
  handled_by   uuid,
  handled_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (cardinality(photos) <= 8)
);
CREATE INDEX guest_reports_booking ON public.guest_reports (booking_id, created_at);
CREATE INDEX guest_reports_company_open ON public.guest_reports (company_id) WHERE status = 'open';
CREATE UNIQUE INDEX guest_reports_one_self_return ON public.guest_reports (booking_id) WHERE kind = 'self_return';

ALTER TABLE public.guest_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_reports FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.guest_reports FROM authenticated;
CREATE POLICY guest_reports_staff_select ON public.guest_reports
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- Upload tickets: nobody reads them directly (RLS on, no policies).
CREATE TABLE public.guest_photo_tickets (
  path        text PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id  uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX guest_photo_tickets_booking ON public.guest_photo_tickets (booking_id, created_at);
ALTER TABLE public.guest_photo_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_photo_tickets FROM anon, authenticated;

-- ── 2. Company settings ──────────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN guest_self_return_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN guest_self_return_instructions text
    CHECK (guest_self_return_instructions IS NULL OR char_length(guest_self_return_instructions) <= 2000);

-- ── 3. Photo storage ─────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('guest-report-photos', 'guest-report-photos', false, 10485760,
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
ON CONFLICT (id) DO UPDATE SET public = false;

-- True only for a path handed out by guest_photo_ticket() that hasn't expired.
CREATE FUNCTION public.guest_photo_upload_allowed(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.guest_photo_tickets t WHERE t.path = p_name AND t.expires_at > now())
$$;
REVOKE ALL ON FUNCTION public.guest_photo_upload_allowed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_photo_upload_allowed(text) TO anon, authenticated;

CREATE POLICY "Guests upload ticketed report photos"
  ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'guest-report-photos' AND public.guest_photo_upload_allowed(name));
CREATE POLICY "Staff read own company guest report photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'guest-report-photos'
         AND (storage.foldername(name))[1] = public.current_staff_company_id()::text);

-- ── Time windows (shared by the guest functions) ─────────────────────────────
CREATE FUNCTION public.guest_report_window_open(p_kind text, p_status text, p_pickup timestamptz, p_return timestamptz, p_tz text)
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

-- ── 4a. What the guest sees ──────────────────────────────────────────────────
CREATE FUNCTION public.get_guest_reports(p_code text, p_token uuid)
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
BEGIN
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_tz := coalesce(public.company_tz(v_b.company_id), 'UTC');
  SELECT s.contact_phone, s.guest_self_return_enabled, s.guest_self_return_instructions INTO v_s
    FROM public.company_settings s WHERE s.id = v_b.company_id;
  v_self := coalesce(v_s.guest_self_return_enabled, false)
            AND coalesce(btrim(v_s.guest_self_return_instructions), '') <> ''
            AND public.guest_report_window_open('self_return', v_b.status, v_b.pickup_at, v_b.return_at, v_tz)
            AND NOT EXISTS (SELECT 1 FROM public.guest_reports r WHERE r.booking_id = v_b.id AND r.kind = 'self_return');

  RETURN jsonb_build_object(
    'phone', v_s.contact_phone,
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

-- ── 3b. Upload tickets ───────────────────────────────────────────────────────
CREATE FUNCTION public.guest_photo_ticket(p_code text, p_token uuid, p_kind text, p_count int)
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

-- ── 4b. The guest sends a report ─────────────────────────────────────────────
CREATE FUNCTION public.guest_submit_report(p_code text, p_token uuid, p_kind text, p_details jsonb, p_photos text[])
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
  IF coalesce(p_kind, '') NOT IN ('problem', 'self_return', 'lost_item') OR jsonb_typeof(coalesce(p_details, 'null'::jsonb)) <> 'object' THEN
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

  INSERT INTO public.guest_reports (company_id, booking_id, kind, details, photos)
  VALUES (v_b.company_id, v_b.id, p_kind, v_details, v_photos)
  RETURNING id INTO v_id;
  DELETE FROM public.guest_photo_tickets WHERE path = ANY (v_photos);
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_submit_report(text, uuid, text, jsonb, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_submit_report(text, uuid, text, jsonb, text[]) TO anon, authenticated;

-- ── Staff: mark handled / found / not found, with a reply the guest sees ─────
CREATE FUNCTION public.staff_handle_guest_report(p_id uuid, p_status text, p_reply text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kind  text;
  v_reply text := nullif(btrim(coalesce(p_reply, '')), '');
BEGIN
  IF NOT public.current_staff_can_manage() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  SELECT r.kind INTO v_kind FROM public.guest_reports r
   WHERE r.id = p_id AND r.company_id = public.current_staff_company_id()
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF coalesce(char_length(v_reply), 0) > 1000
     OR (v_kind = 'lost_item' AND coalesce(p_status, '') NOT IN ('open', 'found', 'not_found'))
     OR (v_kind <> 'lost_item' AND coalesce(p_status, '') NOT IN ('open', 'handled')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  UPDATE public.guest_reports
     SET status = p_status, staff_reply = v_reply,
         handled_by = CASE WHEN p_status = 'open' THEN NULL ELSE public.current_staff_profile_id() END,
         handled_at = CASE WHEN p_status = 'open' THEN NULL ELSE now() END
   WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.staff_handle_guest_report(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_handle_guest_report(uuid, text, text) TO authenticated;

COMMIT;
