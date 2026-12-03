-- Migration 102: push notifications, PR 1 (setup, settings, missed-handover reminder)
--
-- Web Push for staff. Nothing here uses the service-role key:
--   * Staff register their own devices (register_push_subscription) and read, mute and
--     delete only their own rows (RLS).
--   * Company-wide on/off and audience per notification type: admins/managers only (RLS).
--   * A pg_cron job (every 15 min) queues missed-handover pushes into push_outbox and then
--     calls the app's /api/push/deliver route (pg_net). That route gets the queued pushes
--     through two functions that only answer with the delivery secret, which is kept in
--     Supabase Vault (names 'push_deliver_secret' and 'push_deliver_url') and in Vercel.
--   * Until the Vault secrets exist, pushes are queued but nobody can collect them.
--
-- Rollback: supabase/rollback/102_rollback.sql

BEGIN;

-- ── 1. Notification types (shared list with defaults) ───────────────────────
CREATE TABLE IF NOT EXISTS public.notification_types (
  key               text PRIMARY KEY,
  default_enabled   boolean NOT NULL DEFAULT true,
  default_audience  text[]  NOT NULL,
  sort_order        integer NOT NULL DEFAULT 0,
  CONSTRAINT notification_types_audience_valid
    CHECK (default_audience <@ ARRAY['everyone','admins','managers','cleaning','mechanical']::text[])
);

INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order)
VALUES ('missed_handover', true, ARRAY['admins','managers'], 10)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.notification_types ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notification_types_select ON public.notification_types;
CREATE POLICY notification_types_select ON public.notification_types
  FOR SELECT TO authenticated USING (true);

-- ── 2. Helper: the caller's staff profile id ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.current_staff_profile_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT profile_id FROM public.staff_profiles WHERE auth_user_id = auth.uid() LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.current_staff_profile_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_profile_id() TO authenticated;

-- ── 3. Company settings per type (no row = the type's defaults) ──────────────
CREATE TABLE IF NOT EXISTS public.company_notification_settings (
  company_id         uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  notification_type  text NOT NULL REFERENCES public.notification_types(key) ON DELETE CASCADE,
  enabled            boolean NOT NULL DEFAULT true,
  audience           text[]  NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, notification_type),
  CONSTRAINT company_notification_settings_audience_valid
    CHECK (audience <@ ARRAY['everyone','admins','managers','cleaning','mechanical']::text[])
);

ALTER TABLE public.company_notification_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_notification_settings_select ON public.company_notification_settings;
CREATE POLICY company_notification_settings_select ON public.company_notification_settings
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
DROP POLICY IF EXISTS company_notification_settings_insert ON public.company_notification_settings;
CREATE POLICY company_notification_settings_insert ON public.company_notification_settings
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
DROP POLICY IF EXISTS company_notification_settings_update ON public.company_notification_settings;
CREATE POLICY company_notification_settings_update ON public.company_notification_settings
  FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
DROP POLICY IF EXISTS company_notification_settings_delete ON public.company_notification_settings;
CREATE POLICY company_notification_settings_delete ON public.company_notification_settings
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- ── 4. Personal settings: muted types and quiet hours (company time zone) ────
CREATE TABLE IF NOT EXISTS public.staff_notification_prefs (
  profile_id   uuid PRIMARY KEY REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  muted_types  text[] NOT NULL DEFAULT '{}',
  quiet_start  time,
  quiet_end    time,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_notification_prefs_quiet_pair
    CHECK ((quiet_start IS NULL) = (quiet_end IS NULL))
);

ALTER TABLE public.staff_notification_prefs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_notification_prefs_own ON public.staff_notification_prefs;
CREATE POLICY staff_notification_prefs_own ON public.staff_notification_prefs
  FOR ALL TO authenticated
  USING (profile_id = public.current_staff_profile_id() AND company_id = public.current_staff_company_id())
  WITH CHECK (profile_id = public.current_staff_profile_id() AND company_id = public.current_staff_company_id());

-- ── 5. Devices ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  profile_id    uuid NOT NULL REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  locale        text NOT NULL DEFAULT 'en',
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_profile ON public.push_subscriptions(profile_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS push_subscriptions_select_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_select_own ON public.push_subscriptions
  FOR SELECT TO authenticated
  USING (profile_id = public.current_staff_profile_id() AND company_id = public.current_staff_company_id());
DROP POLICY IF EXISTS push_subscriptions_delete_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_delete_own ON public.push_subscriptions
  FOR DELETE TO authenticated
  USING (profile_id = public.current_staff_profile_id() AND company_id = public.current_staff_company_id());
-- No insert/update policies: devices are added only through register_push_subscription.

-- Only real browser push services are accepted (the delivery route posts to this URL).
CREATE OR REPLACE FUNCTION public.register_push_subscription(
  p_endpoint   text,
  p_p256dh     text,
  p_auth       text,
  p_locale     text,
  p_user_agent text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile  uuid;
  v_company  uuid;
  v_id       uuid;
BEGIN
  SELECT profile_id, company_id INTO v_profile, v_company
  FROM public.staff_profiles
  WHERE auth_user_id = auth.uid() AND active
  LIMIT 1;
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  IF p_endpoint IS NULL OR length(p_endpoint) > 2000
     OR p_endpoint !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/'
     OR p_p256dh IS NULL OR length(p_p256dh) NOT BETWEEN 20 AND 200
     OR p_auth IS NULL OR length(p_auth) NOT BETWEEN 8 AND 100 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.push_subscriptions (company_id, profile_id, endpoint, p256dh, auth, locale, user_agent)
  VALUES (
    v_company, v_profile, p_endpoint, p_p256dh, p_auth,
    CASE WHEN p_locale IN ('en','de','sk','pl','cs') THEN p_locale ELSE 'en' END,
    left(p_user_agent, 300)
  )
  ON CONFLICT (endpoint) DO UPDATE
    SET company_id = EXCLUDED.company_id,
        profile_id = EXCLUDED.profile_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        locale = EXCLUDED.locale,
        user_agent = EXCLUDED.user_agent,
        last_seen_at = now()
  RETURNING id INTO v_id;

  -- At most 10 devices per person: drop the oldest.
  DELETE FROM public.push_subscriptions
  WHERE profile_id = v_profile
    AND id NOT IN (
      SELECT id FROM public.push_subscriptions
      WHERE profile_id = v_profile
      ORDER BY last_seen_at DESC
      LIMIT 10
    );

  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.register_push_subscription(text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_push_subscription(text, text, text, text, text) TO authenticated;

-- ── 6. Outbox ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.push_outbox (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  profile_id         uuid NOT NULL REFERENCES public.staff_profiles(profile_id) ON DELETE CASCADE,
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
  UNIQUE (profile_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_push_outbox_pending ON public.push_outbox(status, not_before);

ALTER TABLE public.push_outbox ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS push_outbox_select_own ON public.push_outbox;
CREATE POLICY push_outbox_select_own ON public.push_outbox
  FOR SELECT TO authenticated
  USING (profile_id = public.current_staff_profile_id() AND company_id = public.current_staff_company_id());
-- No insert/update/delete policies: only the functions below write here.

-- ── 7. Internal helpers (no one but the owner may call them) ─────────────────
CREATE OR REPLACE FUNCTION public.notification_audience_matches(
  p_audience text[], p_role text, p_can_manage boolean, p_can_clean boolean, p_can_mechanical boolean
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'everyone' = ANY (p_audience)
      OR ('admins' = ANY (p_audience) AND p_role = 'admin')
      OR ('managers' = ANY (p_audience) AND COALESCE(p_can_manage, false))
      OR ('cleaning' = ANY (p_audience) AND COALESCE(p_can_clean, false))
      OR ('mechanical' = ANY (p_audience) AND COALESCE(p_can_mechanical, false))
$$;
REVOKE ALL ON FUNCTION public.notification_audience_matches(text[], text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;

-- True while the local time (in p_tz) lies in [start, end); handles overnight ranges.
CREATE OR REPLACE FUNCTION public.notification_in_quiet_hours(p_start time, p_end time, p_tz text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN p_start IS NULL OR p_end IS NULL OR p_start = p_end THEN false
    WHEN p_start < p_end THEN (now() AT TIME ZONE p_tz)::time >= p_start AND (now() AT TIME ZONE p_tz)::time < p_end
    ELSE (now() AT TIME ZONE p_tz)::time >= p_start OR (now() AT TIME ZONE p_tz)::time < p_end
  END
$$;
REVOKE ALL ON FUNCTION public.notification_in_quiet_hours(time, time, text) FROM PUBLIC, anon, authenticated;

-- Daytime reminders: now if it is 07:00–20:59 locally, otherwise the next 07:00.
CREATE OR REPLACE FUNCTION public.notification_daytime_from(p_tz text)
RETURNS timestamptz
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN extract(hour FROM now() AT TIME ZONE p_tz) BETWEEN 7 AND 20 THEN now()
    WHEN extract(hour FROM now() AT TIME ZONE p_tz) >= 21
      THEN (((now() AT TIME ZONE p_tz)::date + 1) + time '07:00') AT TIME ZONE p_tz
    ELSE ((now() AT TIME ZONE p_tz)::date + time '07:00') AT TIME ZONE p_tz
  END
$$;
REVOKE ALL ON FUNCTION public.notification_daytime_from(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.push_secret_ok(p_secret text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_secret IS NOT NULL
     AND length(p_secret) >= 32
     AND EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
       WHERE name = 'push_deliver_secret' AND decrypted_secret = p_secret
     )
$$;
REVOKE ALL ON FUNCTION public.push_secret_ok(text) FROM PUBLIC, anon, authenticated;

-- ── 8. Queue: missed handovers ────────────────────────────────────────────────
-- Same rule as the Operations "missed handover" list: confirmed/on-rent, handover-stage
-- checklist not completed, pickup's calendar day (company time zone, demo-aware clock)
-- has ended. Only pickups from the last 3 days, once per booking and person, only for
-- people with a device, the type switched on, matching the audience and not muted.
-- The cron job calls it for all companies; staff may call it for their own company only.
CREATE OR REPLACE FUNCTION public.queue_missed_handover_pushes(p_company_id uuid DEFAULT NULL)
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

  WITH co AS (
    SELECT cs.id AS company_id,
           COALESCE(NULLIF(cs.company_timezone, ''), 'UTC') AS tz,
           public.get_company_now(cs.id) AS now_at
    FROM public.company_settings cs
    WHERE p_company_id IS NULL OR cs.id = p_company_id
  ),
  cfg AS (
    SELECT co.*, COALESCE(s.audience, t.default_audience) AS audience
    FROM co
    JOIN public.notification_types t ON t.key = 'missed_handover'
    LEFT JOIN public.company_notification_settings s
           ON s.company_id = co.company_id AND s.notification_type = t.key
    WHERE COALESCE(s.enabled, t.default_enabled)
  ),
  missed AS (
    SELECT ob.id AS booking_id, ob.company_id, ob.booking_number, ob.customer_name,
           ob.vehicle_name, ob.pickup_at, cfg.audience, cfg.tz,
           (SELECT ci.id FROM public.checklist_instances ci
             WHERE ci.booking_id = ob.id AND ci.company_id = ob.company_id
               AND ci.checklist_type IN ('pickup','handover')
             ORDER BY ci.created_at DESC LIMIT 1) AS checklist_id
    FROM cfg
    JOIN public.ops_bookings ob ON ob.company_id = cfg.company_id
    WHERE ob.booking_status IN ('confirmed','on_rent')
      AND NOT ob.handover_checklist_done
      AND ob.pickup_at < cfg.now_at
      AND ob.pickup_at >= cfg.now_at - interval '3 days'
      AND (ob.pickup_at AT TIME ZONE cfg.tz)::date < (cfg.now_at AT TIME ZONE cfg.tz)::date
  ),
  ins AS (
    INSERT INTO public.push_outbox (company_id, profile_id, notification_type, dedupe_key, payload, not_before)
    SELECT m.company_id, sp.profile_id, 'missed_handover', 'missed_handover:' || m.booking_id,
           jsonb_build_object(
             'booking_id', m.booking_id,
             'booking_number', m.booking_number,
             'customer_name', m.customer_name,
             'vehicle_name', m.vehicle_name,
             'pickup_at', m.pickup_at,
             'path', CASE WHEN m.checklist_id IS NOT NULL
                          THEN '/staff/checklists/' || m.checklist_id
                          ELSE '/staff/bookings/' || m.booking_id END
           ),
           public.notification_daytime_from(m.tz)
    FROM missed m
    JOIN public.staff_profiles sp
      ON sp.company_id = m.company_id AND sp.active AND sp.auth_user_id IS NOT NULL
    WHERE public.notification_audience_matches(m.audience, sp.role, sp.can_manage, sp.can_clean, sp.can_mechanical)
      AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.profile_id = sp.profile_id)
      AND NOT EXISTS (SELECT 1 FROM public.staff_notification_prefs p
                       WHERE p.profile_id = sp.profile_id AND 'missed_handover' = ANY (p.muted_types))
    ON CONFLICT (profile_id, dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM ins;

  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_missed_handover_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_missed_handover_pushes(uuid) TO authenticated;

-- ── 9. Delivery (only with the Vault secret) ──────────────────────────────────
-- Hands out up to p_limit due pushes with the recipient's devices and marks them 'sending'.
-- First skips pushes that are no longer wanted (type off, muted, no device, person
-- inactive, older than 2 days) and gives up after 5 attempts.
CREATE OR REPLACE FUNCTION public.claim_push_batch(p_secret text, p_limit integer DEFAULT 100)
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

  UPDATE public.push_outbox o
  SET status = 'skipped', sent_at = now(), last_error = 'not_wanted'
  WHERE o.status = 'queued'
    AND (
      o.created_at < now() - interval '2 days'
      OR NOT EXISTS (SELECT 1 FROM public.staff_profiles sp
                      WHERE sp.profile_id = o.profile_id AND sp.company_id = o.company_id AND sp.active)
      OR NOT EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.profile_id = o.profile_id)
      OR EXISTS (SELECT 1 FROM public.staff_notification_prefs p
                  WHERE p.profile_id = o.profile_id AND o.notification_type = ANY (p.muted_types))
      OR EXISTS (SELECT 1 FROM public.company_notification_settings s
                  WHERE s.company_id = o.company_id AND s.notification_type = o.notification_type AND NOT s.enabled)
    );

  UPDATE public.push_outbox
  SET status = 'failed'
  WHERE status IN ('queued','sending') AND attempts >= 5
    AND (status = 'queued' OR claimed_at < now() - interval '10 minutes');

  WITH due AS (
    SELECT o.id
    FROM public.push_outbox o
    JOIN public.company_settings cs ON cs.id = o.company_id
    LEFT JOIN public.staff_notification_prefs p ON p.profile_id = o.profile_id
    WHERE (o.status = 'queued' OR (o.status = 'sending' AND o.claimed_at < now() - interval '10 minutes'))
      AND o.not_before <= now()
      AND NOT public.notification_in_quiet_hours(p.quiet_start, p.quiet_end, COALESCE(NULLIF(cs.company_timezone, ''), 'UTC'))
    ORDER BY o.created_at
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500))
    FOR UPDATE OF o SKIP LOCKED
  ),
  upd AS (
    UPDATE public.push_outbox o
    SET status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM due
    WHERE o.id = due.id
    RETURNING o.id, o.profile_id, o.notification_type, o.payload
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', u.id,
           'type', u.notification_type,
           'payload', u.payload,
           'devices', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                'id', ps.id, 'endpoint', ps.endpoint, 'p256dh', ps.p256dh,
                                'auth', ps.auth, 'locale', ps.locale)), '[]'::jsonb)
                       FROM public.push_subscriptions ps WHERE ps.profile_id = u.profile_id)
         )), '[]'::jsonb)
  INTO v_result
  FROM upd u;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_push_batch(text, integer) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_push_batch(text, integer) TO anon;

-- p_results: {"sent":[outbox ids], "failed":[{"id":..,"error":".."}], "gone":[device ids]}
CREATE OR REPLACE FUNCTION public.report_push_results(p_secret text, p_results jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.push_secret_ok(p_secret) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  UPDATE public.push_outbox
  SET status = 'sent', sent_at = now(), last_error = NULL
  WHERE status = 'sending'
    AND id IN (SELECT (x)::uuid FROM jsonb_array_elements_text(COALESCE(p_results->'sent', '[]'::jsonb)) AS x);

  UPDATE public.push_outbox o
  SET status = CASE WHEN o.attempts >= 5 THEN 'failed' ELSE 'queued' END,
      last_error = left(f->>'error', 500)
  FROM jsonb_array_elements(COALESCE(p_results->'failed', '[]'::jsonb)) AS f
  WHERE o.status = 'sending' AND o.id = (f->>'id')::uuid;

  DELETE FROM public.push_subscriptions
  WHERE id IN (SELECT (x)::uuid FROM jsonb_array_elements_text(COALESCE(p_results->'gone', '[]'::jsonb)) AS x);
END;
$$;
REVOKE ALL ON FUNCTION public.report_push_results(text, jsonb) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.report_push_results(text, jsonb) TO anon;

-- ── 10. The job: queue, then wake the delivery route if anything is due ──────
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';

  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'push_deliver_url';
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'push_deliver_secret';
  IF v_url IS NULL OR v_secret IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM net.http_post(
      url := v_url,
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000
    );
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

COMMIT;

-- ── Job (outside the transaction: pg_cron manages its own) ───────────────────
CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'push-notifications';
SELECT cron.schedule(
  'push-notifications',
  '*/15 * * * *',
  $$SELECT public.run_push_notifications()$$
);
