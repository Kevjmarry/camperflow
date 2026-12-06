-- Migration 124: guest portal PR 6a: guest trip photos with marketing consent
--
-- 1. company_settings.guest_trip_photos_enabled: the company asks guests for trip photos (off by
--    default). Not granted to anon: guests learn it from get_guest_trip_photos().
-- 2. guest_trip_photos: one row per photo the guest shared, with the consent they gave: the exact
--    wording they ticked, its language and when; withdrawn_at once they withdraw it (staff then
--    see "don't use"). Staff of the company read; nobody writes directly.
-- 3. Photos use the private bucket and single-use tickets from migration 123 (kind 'trip_photo'):
--    guest_report_window_open() and guest_photo_ticket() are replaced to know the new kind; the
--    other kinds behave exactly as before.
-- 4. get_guest_trip_photos / guest_add_trip_photos / guest_withdraw_trip_photo_consent: main guest
--    link only. Photos can be shared once the camper is picked up (on_rent or completed) until 60
--    days after the return time, up to 10 per booking. Withdrawing works at any time.
--
-- No service-role key. Rollback: supabase/rollback/124_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN guest_trip_photos_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE public.guest_trip_photos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id      uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  path            text NOT NULL UNIQUE,
  consent_text    text NOT NULL CHECK (char_length(consent_text) BETWEEN 10 AND 1000),
  consent_locale  text NOT NULL CHECK (consent_locale ~ '^[a-z]{2}$'),
  consented_at    timestamptz NOT NULL DEFAULT now(),
  withdrawn_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX guest_trip_photos_booking ON public.guest_trip_photos (booking_id, created_at);
CREATE INDEX guest_trip_photos_company ON public.guest_trip_photos (company_id, created_at);

ALTER TABLE public.guest_trip_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_trip_photos FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.guest_trip_photos FROM authenticated;
CREATE POLICY guest_trip_photos_staff_select ON public.guest_trip_photos
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── Time windows: 123 + 'trip_photo' ────────────────────────────────────────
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
    ELSE false END
$$;
REVOKE ALL ON FUNCTION public.guest_report_window_open(text, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;

-- ── Upload tickets: 123 + 'trip_photo' (company switch, 10 per booking) ─────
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
  v_max := CASE p_kind WHEN 'problem' THEN 6 WHEN 'self_return' THEN 8 WHEN 'lost_item' THEN 2 WHEN 'trip_photo' THEN 10 END;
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

-- ── What the guest sees ──────────────────────────────────────────────────────
CREATE FUNCTION public.get_guest_trip_photos(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b       record;
  v_enabled boolean;
BEGIN
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_enabled := coalesce((SELECT s.guest_trip_photos_enabled FROM public.company_settings s WHERE s.id = v_b.company_id), false);
  RETURN jsonb_build_object(
    'enabled', v_enabled,
    'open', v_enabled AND public.guest_report_window_open('trip_photo', v_b.status, v_b.pickup_at, v_b.return_at,
                                                          coalesce(public.company_tz(v_b.company_id), 'UTC')),
    'max', 10,
    'photos', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', p.id, 'created_at', p.created_at, 'withdrawn_at', p.withdrawn_at) ORDER BY p.created_at)
        FROM public.guest_trip_photos p
       WHERE p.booking_id = v_b.id AND p.company_id = v_b.company_id), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.get_guest_trip_photos(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_trip_photos(text, uuid) TO anon, authenticated;

-- ── The guest shares photos (with consent) ───────────────────────────────────
CREATE FUNCTION public.guest_add_trip_photos(p_code text, p_token uuid, p_paths text[], p_consent_text text, p_locale text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b       record;
  v_paths   text[] := coalesce(p_paths, '{}');
  v_consent text := btrim(coalesce(p_consent_text, ''));
BEGIN
  IF cardinality(v_paths) NOT BETWEEN 1 AND 10 OR char_length(v_consent) NOT BETWEEN 10 AND 1000
     OR coalesce(p_locale, '') !~ '^[a-z]{2}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT coalesce((SELECT s.guest_trip_photos_enabled FROM public.company_settings s WHERE s.id = v_b.company_id), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  IF NOT public.guest_report_window_open('trip_photo', v_b.status, v_b.pickup_at, v_b.return_at, coalesce(public.company_tz(v_b.company_id), 'UTC')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'closed');
  END IF;
  IF (SELECT count(*) FROM public.guest_trip_photos p WHERE p.booking_id = v_b.id) + cardinality(v_paths) > 10 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;
  -- Every photo: a trip_photo ticket for this booking, and the file is really there.
  IF (SELECT count(DISTINCT p) FROM unnest(v_paths) p) <> cardinality(v_paths) OR EXISTS (
       SELECT 1 FROM unnest(v_paths) p
        WHERE NOT EXISTS (SELECT 1 FROM public.guest_photo_tickets t
                           WHERE t.path = p AND t.booking_id = v_b.id AND t.company_id = v_b.company_id AND t.kind = 'trip_photo')
           OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'guest-report-photos' AND o.name = p)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'photos');
  END IF;

  INSERT INTO public.guest_trip_photos (company_id, booking_id, path, consent_text, consent_locale)
  SELECT v_b.company_id, v_b.id, p, v_consent, p_locale FROM unnest(v_paths) p;
  DELETE FROM public.guest_photo_tickets WHERE path = ANY (v_paths);
  RETURN jsonb_build_object('ok', true, 'count', cardinality(v_paths));
END;
$$;
REVOKE ALL ON FUNCTION public.guest_add_trip_photos(text, uuid, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_add_trip_photos(text, uuid, text[], text, text) TO anon, authenticated;

-- ── The guest withdraws consent (all their photos, any time) ─────────────────
CREATE FUNCTION public.guest_withdraw_trip_photo_consent(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
  v_n int;
BEGIN
  SELECT b.id, b.company_id INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  UPDATE public.guest_trip_photos SET withdrawn_at = now()
   WHERE booking_id = v_b.id AND company_id = v_b.company_id AND withdrawn_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'count', v_n);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_withdraw_trip_photo_consent(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_withdraw_trip_photo_consent(text, uuid) TO anon, authenticated;

COMMIT;
