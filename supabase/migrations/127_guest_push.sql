-- Migration 127: push notifications, PR 4 (guest pushes)
--
-- Guests turn on trip reminders per device on their trip page (opt-in; emails stay as they are).
-- Four guest types, each switched on/off per company (company_notification_settings, audience
-- unused = '{}'); all on by default:
--   guest_checkin_reminder  pickup within 3 days, online check-in not sent; from 10:00     → check-in page
--   guest_pickup_tomorrow   the day before pickup, from 18:00                              → trip page
--   guest_return_tomorrow   the day before return, from 18:00 (mentions self-return)       → trip page
--   guest_staff_reply       instantly when staff reply to the guest's report               → reports page
--
-- Access: devices are registered with the booking number + the booking's secret guest token
-- (guest_access_token only; the co-driver link gets nothing), confirmed/on_rent bookings
-- until the return. At most 5 devices per booking. Devices are removed 7 days after the
-- return or when the booking is cancelled.
-- Delivery: claim_guest_push_batch / report_guest_push_results, guarded by the same secret as
-- the staff pushes (Vault), called by /api/push/deliver as anon. The token is never stored in
-- the queue: the claim returns it so the route can build the tap link.
--
-- Re-created from its live 126 definition: run_push_notifications (also queues guest
-- reminders, removes old guest devices, wakes delivery for guest pushes).
-- No service-role key. New tables have RLS with no anon access.
--
-- Rollback: supabase/rollback/127_rollback.sql

BEGIN;

-- ── 1. Types ─────────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('guest_checkin_reminder', true, ARRAY[]::text[], 200),
  ('guest_pickup_tomorrow',  true, ARRAY[]::text[], 210),
  ('guest_return_tomorrow',  true, ARRAY[]::text[], 220),
  ('guest_staff_reply',      true, ARRAY[]::text[], 230)
ON CONFLICT (key) DO NOTHING;

-- ── 2. Guest devices ─────────────────────────────────────────────────────────
CREATE TABLE public.guest_push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id    uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  locale        text NOT NULL DEFAULT 'en',
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX guest_push_subscriptions_booking ON public.guest_push_subscriptions (booking_id);
ALTER TABLE public.guest_push_subscriptions ENABLE ROW LEVEL SECURITY;
-- No policies: only the functions below read or write guest devices.

-- ── 3. Guest push queue ──────────────────────────────────────────────────────
CREATE TABLE public.guest_push_outbox (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id         uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  notification_type  text NOT NULL REFERENCES public.notification_types(key) ON DELETE CASCADE,
  dedupe_key         text NOT NULL,
  payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
  status             text NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued','sending','sent','skipped','failed')),
  attempts           integer NOT NULL DEFAULT 0,
  not_before         timestamptz NOT NULL DEFAULT now(),
  claimed_at         timestamptz,
  sent_at            timestamptz,
  last_error         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id, dedupe_key)
);
CREATE INDEX guest_push_outbox_pending ON public.guest_push_outbox (status, not_before);
ALTER TABLE public.guest_push_outbox ENABLE ROW LEVEL SECURITY;
-- Staff read their own company's guest pushes (no tokens or device data in here).
CREATE POLICY guest_push_outbox_select_staff ON public.guest_push_outbox
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 4. Internal: the booking behind a guest link (main token only) ───────────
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

-- Is a guest type switched on for the company? (default: on)
CREATE OR REPLACE FUNCTION public.guest_push_type_enabled(p_company_id uuid, p_type text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT s.enabled FROM public.company_notification_settings s
      WHERE s.company_id = p_company_id AND s.notification_type = p_type),
    (SELECT t.default_enabled FROM public.notification_types t WHERE t.key = p_type),
    false)
$$;
REVOKE ALL ON FUNCTION public.guest_push_type_enabled(uuid, text) FROM PUBLIC, anon, authenticated;

-- ── 5. Guest functions (anon; booking number + secret guest token) ───────────
-- Card state for this device: available = a guest type is on and the trip isn't over.
CREATE OR REPLACE FUNCTION public.get_guest_push(p_code text, p_token uuid, p_endpoint text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
BEGIN
  SELECT * INTO v_b FROM public.guest_push_booking(p_code, p_token);
  IF v_b.booking_id IS NULL THEN
    RETURN jsonb_build_object('available', false, 'registered', false);
  END IF;
  RETURN jsonb_build_object(
    'available', EXISTS (SELECT 1 FROM unnest(ARRAY['guest_checkin_reminder','guest_pickup_tomorrow',
                                                    'guest_return_tomorrow','guest_staff_reply']) AS t(k)
                          WHERE public.guest_push_type_enabled(v_b.company_id, t.k)),
    'registered', p_endpoint IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.guest_push_subscriptions s
      WHERE s.booking_id = v_b.booking_id AND s.endpoint = p_endpoint));
END;
$$;
REVOKE ALL ON FUNCTION public.get_guest_push(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_push(text, uuid, text) TO anon, authenticated;

-- Only real browser push services are accepted (same rule as staff devices, migration 102).
CREATE OR REPLACE FUNCTION public.register_guest_push(
  p_code text, p_token uuid, p_endpoint text, p_p256dh text, p_auth text, p_locale text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
BEGIN
  IF p_endpoint IS NULL OR length(p_endpoint) > 2000
     OR p_endpoint !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/'
     OR p_p256dh IS NULL OR length(p_p256dh) NOT BETWEEN 20 AND 200
     OR p_auth IS NULL OR length(p_auth) NOT BETWEEN 8 AND 100 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  SELECT * INTO v_b FROM public.guest_push_booking(p_code, p_token);
  IF v_b.booking_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('guest_push:' || v_b.booking_id::text));
  IF NOT EXISTS (SELECT 1 FROM public.guest_push_subscriptions WHERE endpoint = p_endpoint AND booking_id = v_b.booking_id)
     AND (SELECT count(*) FROM public.guest_push_subscriptions WHERE booking_id = v_b.booking_id) >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;

  INSERT INTO public.guest_push_subscriptions (company_id, booking_id, endpoint, p256dh, auth, locale)
  VALUES (v_b.company_id, v_b.booking_id, p_endpoint, p_p256dh, p_auth,
          CASE WHEN p_locale IN ('en','de','sk','pl','cs') THEN p_locale ELSE 'en' END)
  ON CONFLICT (endpoint) DO UPDATE
    SET company_id = EXCLUDED.company_id,
        booking_id = EXCLUDED.booking_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        locale = EXCLUDED.locale,
        last_seen_at = now();

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.register_guest_push(text, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_guest_push(text, uuid, text, text, text, text) TO anon, authenticated;

-- Removes this device from the booking (works until the trip is over, like registering).
CREATE OR REPLACE FUNCTION public.unregister_guest_push(p_code text, p_token uuid, p_endpoint text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b record;
BEGIN
  SELECT * INTO v_b FROM public.guest_push_booking(p_code, p_token);
  IF v_b.booking_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  DELETE FROM public.guest_push_subscriptions WHERE booking_id = v_b.booking_id AND endpoint = p_endpoint;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.unregister_guest_push(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.unregister_guest_push(text, uuid, text) TO anon, authenticated;

-- ── 6. Internal: queue one guest push (company switch on, booking has a device) ─
CREATE OR REPLACE FUNCTION public.guest_push_enqueue(
  p_company_id uuid, p_booking_id uuid, p_type text, p_dedupe text, p_payload jsonb,
  p_not_before timestamptz DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF NOT public.guest_push_type_enabled(p_company_id, p_type)
     OR NOT EXISTS (SELECT 1 FROM public.guest_push_subscriptions s
                     WHERE s.booking_id = p_booking_id AND s.company_id = p_company_id) THEN
    RETURN 0;
  END IF;
  INSERT INTO public.guest_push_outbox (company_id, booking_id, notification_type, dedupe_key, payload, not_before)
  VALUES (p_company_id, p_booking_id, p_type, p_dedupe, p_payload, COALESCE(p_not_before, now()))
  ON CONFLICT (booking_id, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.guest_push_enqueue(uuid, uuid, text, text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;

-- ── 7. Scheduled: check-in reminder, pickup tomorrow, return tomorrow ────────
-- The cron job calls it for all companies; staff may call it for their own company only.
CREATE OR REPLACE FUNCTION public.queue_guest_reminder_pushes(p_company_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer := 0;
  r record;
BEGIN
  IF auth.uid() IS NOT NULL
     AND (p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    WITH co AS (
      SELECT cs.id AS company_id,
             public.company_tz(cs.id) AS tz,
             (public.get_company_now(cs.id) AT TIME ZONE public.company_tz(cs.id))::date AS today,
             COALESCE(cs.guest_self_return_enabled, false) AS self_return
      FROM public.company_settings cs
      WHERE p_company_id IS NULL OR cs.id = p_company_id
    )
    SELECT b.id, b.company_id, b.status, b.pickup_at, b.return_at, co.tz, co.today, co.self_return,
           (b.pickup_at AT TIME ZONE co.tz)::date AS pickup_day,
           (b.return_at AT TIME ZONE co.tz)::date AS return_day,
           (SELECT v.name FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id = b.company_id) AS vehicle_name
    FROM co
    JOIN public.bookings b ON b.company_id = co.company_id
    WHERE b.status IN ('confirmed','on_rent')
      AND EXISTS (SELECT 1 FROM public.guest_push_subscriptions s WHERE s.booking_id = b.id)
      AND ((b.pickup_at AT TIME ZONE co.tz)::date BETWEEN co.today + 1 AND co.today + 3
           OR (b.return_at AT TIME ZONE co.tz)::date = co.today + 1)
  LOOP
    -- Check-in reminder: pickup in 1–3 days, online check-in offered and not sent yet.
    IF r.status = 'confirmed' AND r.pickup_day BETWEEN r.today + 1 AND r.today + 3
       AND public.company_has_addon(r.company_id, 'digital_contracts')
       AND NOT EXISTS (SELECT 1 FROM public.booking_renters br
                        WHERE br.booking_id = r.id AND br.company_id = r.company_id AND br.submitted_at IS NOT NULL) THEN
      v_total := v_total + public.guest_push_enqueue(
        r.company_id, r.id, 'guest_checkin_reminder', 'guest_checkin_reminder:' || r.id,
        jsonb_build_object('pickup_at', r.pickup_at, 'tz', r.tz, 'vehicle_name', r.vehicle_name, 'link', 'checkin'),
        GREATEST(((now() AT TIME ZONE r.tz)::date + time '10:00') AT TIME ZONE r.tz,
                 public.notification_daytime_from(r.tz)));
    END IF;

    -- Trip starts tomorrow: from 18:00 the day before.
    IF r.status = 'confirmed' AND r.pickup_day = r.today + 1 THEN
      v_total := v_total + public.guest_push_enqueue(
        r.company_id, r.id, 'guest_pickup_tomorrow', 'guest_pickup_tomorrow:' || r.id || ':' || r.pickup_day,
        jsonb_build_object('pickup_at', r.pickup_at, 'tz', r.tz, 'vehicle_name', r.vehicle_name, 'link', 'trip'),
        GREATEST(((now() AT TIME ZONE r.tz)::date + time '18:00') AT TIME ZONE r.tz,
                 public.notification_daytime_from(r.tz)));
    END IF;

    -- Return tomorrow: from 18:00 the day before.
    IF r.return_day = r.today + 1 THEN
      v_total := v_total + public.guest_push_enqueue(
        r.company_id, r.id, 'guest_return_tomorrow', 'guest_return_tomorrow:' || r.id || ':' || r.return_day,
        jsonb_build_object('return_at', r.return_at, 'tz', r.tz, 'vehicle_name', r.vehicle_name,
                           'self_return', r.self_return, 'link', 'trip'),
        GREATEST(((now() AT TIME ZONE r.tz)::date + time '18:00') AT TIME ZONE r.tz,
                 public.notification_daytime_from(r.tz)));
    END IF;
  END LOOP;

  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_guest_reminder_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_guest_reminder_pushes(uuid) TO authenticated;

-- ── 8. Instant: staff replied to the guest's report ──────────────────────────
-- Never blocks saving the reply: any error is only logged.
CREATE OR REPLACE FUNCTION public.guest_push_on_staff_reply()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    IF public.guest_push_enqueue(
         NEW.company_id, NEW.booking_id, 'guest_staff_reply',
         'guest_staff_reply:' || NEW.id || ':' || md5(NEW.staff_reply),
         jsonb_build_object('report_id', NEW.id, 'kind', NEW.kind, 'link', 'report')) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'guest_push_on_staff_reply failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.guest_push_on_staff_reply() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guest_push_on_staff_reply ON public.guest_reports;
CREATE TRIGGER trg_guest_push_on_staff_reply
  AFTER UPDATE OF staff_reply ON public.guest_reports
  FOR EACH ROW
  WHEN (NEW.staff_reply IS NOT NULL AND btrim(NEW.staff_reply) <> ''
        AND NEW.staff_reply IS DISTINCT FROM OLD.staff_reply)
  EXECUTE FUNCTION public.guest_push_on_staff_reply();

-- ── 9. Stale check for guest pushes ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guest_push_still_relevant(p_type text, p_booking_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_type = 'guest_checkin_reminder' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = p_booking_id AND b.status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM public.booking_renters br
                         WHERE br.booking_id = b.id AND br.submitted_at IS NOT NULL))
    WHEN p_type = 'guest_pickup_tomorrow' THEN EXISTS (
      SELECT 1 FROM public.bookings b WHERE b.id = p_booking_id AND b.status = 'confirmed')
    WHEN p_type IN ('guest_return_tomorrow','guest_staff_reply') THEN EXISTS (
      SELECT 1 FROM public.bookings b WHERE b.id = p_booking_id AND b.status IN ('confirmed','on_rent','completed'))
    ELSE true
  END
$$;
REVOKE ALL ON FUNCTION public.guest_push_still_relevant(text, uuid) FROM PUBLIC, anon, authenticated;

-- Staff may run it for their own company (the delivery runs it for all).
CREATE OR REPLACE FUNCTION public.skip_stale_guest_pushes(p_company_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.uid() IS NOT NULL
     AND (p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  UPDATE public.guest_push_outbox o
  SET status = 'skipped', sent_at = now(), last_error = 'stale'
  WHERE o.status = 'queued'
    AND (p_company_id IS NULL OR o.company_id = p_company_id)
    AND NOT public.guest_push_still_relevant(o.notification_type, o.booking_id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.skip_stale_guest_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.skip_stale_guest_pushes(uuid) TO authenticated;

-- ── 10. Delivery (secret-guarded, like claim_push_batch / report_push_results) ─
CREATE OR REPLACE FUNCTION public.claim_guest_push_batch(p_secret text, p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT public.push_secret_ok(p_secret) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  PERFORM public.skip_stale_guest_pushes(NULL);

  UPDATE public.guest_push_outbox o
  SET status = 'skipped', sent_at = now(), last_error = 'not_wanted'
  WHERE o.status = 'queued'
    AND (
      o.created_at < now() - interval '2 days'
      OR NOT EXISTS (SELECT 1 FROM public.guest_push_subscriptions s WHERE s.booking_id = o.booking_id)
      OR NOT public.guest_push_type_enabled(o.company_id, o.notification_type)
    );

  UPDATE public.guest_push_outbox
  SET status = 'failed'
  WHERE status IN ('queued','sending') AND attempts >= 5
    AND (status = 'queued' OR claimed_at < now() - interval '10 minutes');

  WITH due AS (
    SELECT o.id
    FROM public.guest_push_outbox o
    WHERE (o.status = 'queued' OR (o.status = 'sending' AND o.claimed_at < now() - interval '10 minutes'))
      AND o.not_before <= now()
    ORDER BY o.created_at
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500))
    FOR UPDATE OF o SKIP LOCKED
  ),
  upd AS (
    UPDATE public.guest_push_outbox o
    SET status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM due
    WHERE o.id = due.id
    RETURNING o.id, o.company_id, o.booking_id, o.notification_type, o.payload
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', u.id,
           'type', u.notification_type,
           'payload', u.payload,
           'code', b.booking_number,
           'token', b.guest_access_token,
           'company_name', c.name,
           'devices', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                'id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh,
                                'auth', s.auth, 'locale', s.locale)), '[]'::jsonb)
                       FROM public.guest_push_subscriptions s WHERE s.booking_id = u.booking_id)
         )), '[]'::jsonb)
  INTO v_result
  FROM upd u
  JOIN public.bookings b ON b.id = u.booking_id AND b.company_id = u.company_id
  JOIN public.companies c ON c.id = u.company_id;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_guest_push_batch(text, integer) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_guest_push_batch(text, integer) TO anon;

CREATE OR REPLACE FUNCTION public.report_guest_push_results(p_secret text, p_results jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.push_secret_ok(p_secret) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  UPDATE public.guest_push_outbox
  SET status = 'sent', sent_at = now(), last_error = NULL
  WHERE status = 'sending'
    AND id IN (SELECT (x)::uuid FROM jsonb_array_elements_text(COALESCE(p_results->'sent', '[]'::jsonb)) AS x);

  UPDATE public.guest_push_outbox o
  SET status = CASE WHEN o.attempts >= 5 THEN 'failed' ELSE 'queued' END,
      last_error = left(f->>'error', 500)
  FROM jsonb_array_elements(COALESCE(p_results->'failed', '[]'::jsonb)) AS f
  WHERE o.status = 'sending' AND o.id = (f->>'id')::uuid;

  DELETE FROM public.guest_push_subscriptions
  WHERE id IN (SELECT (x)::uuid FROM jsonb_array_elements_text(COALESCE(p_results->'gone', '[]'::jsonb)) AS x);
END;
$$;
REVOKE ALL ON FUNCTION public.report_guest_push_results(text, jsonb) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.report_guest_push_results(text, jsonb) TO anon;

-- ── 11. The job: as in 126, plus guest reminders and clean-up ────────────────
CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);
  PERFORM public.queue_booking_reminder_pushes(NULL);
  PERFORM public.queue_compliance_pushes(NULL);
  PERFORM public.queue_guest_reminder_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_outbox WHERE created_at < now() - interval '30 days';
  DELETE FROM public.guest_push_subscriptions s
  USING public.bookings b
  WHERE b.id = s.booking_id
    AND (b.status = 'cancelled' OR b.return_at < now() - interval '7 days');

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now())
     OR EXISTS (SELECT 1 FROM public.guest_push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM public.push_wake_delivery();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

COMMIT;
