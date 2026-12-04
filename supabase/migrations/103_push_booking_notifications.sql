-- Migration 103: push notifications, PR 2 (booking and handover pushes for staff)
--
-- Six new types (company on/off, audience and personal mute work as in 102):
--   new_booking_request  instantly when a guest sends a request         admins, managers
--   request_expiring     12 h before an unanswered request expires      admins, managers
--   handover_tomorrow    from 15:00 the day before pickup               cleaning, managers
--   return_today         from 07:00 on the return day                   cleaning, mechanical
--   overdue_return       1 h after the return time, return not done     admins, managers
--   booking_cancelled    instantly (not to the person who cancelled)    admins, managers, cleaning
--
-- Stale check: before sending, pushes whose reason is gone (booking deleted or cancelled,
-- handover/return completed, request answered) are dropped. Applies to missed_handover too.
-- Instant pushes wake /api/push/deliver straight away (pg_net), if the Vault secrets exist.
--
-- Re-created from their live 102 definitions: claim_push_batch (one added condition: the
-- stale check) and run_push_notifications (also queues the new reminders, wakes via helper).
-- No service-role key; nothing new is callable by anon.
--
-- Rollback: supabase/rollback/103_rollback.sql

BEGIN;

-- ── 1. Types ─────────────────────────────────────────────────────────────────
INSERT INTO public.notification_types (key, default_enabled, default_audience, sort_order) VALUES
  ('new_booking_request', true, ARRAY['admins','managers'], 20),
  ('request_expiring',    true, ARRAY['admins','managers'], 30),
  ('handover_tomorrow',   true, ARRAY['cleaning','managers'], 40),
  ('return_today',        true, ARRAY['cleaning','mechanical'], 50),
  ('overdue_return',      true, ARRAY['admins','managers'], 60),
  ('booking_cancelled',   true, ARRAY['admins','managers','cleaning'], 70)
ON CONFLICT (key) DO NOTHING;

-- ── 2. Internal: queue one push for everyone who should get it ───────────────
CREATE OR REPLACE FUNCTION public.push_enqueue(
  p_company_id      uuid,
  p_type            text,
  p_dedupe          text,
  p_payload         jsonb,
  p_not_before      timestamptz DEFAULT NULL,
  p_exclude_profile uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH cfg AS (
    SELECT COALESCE(s.enabled, t.default_enabled) AS enabled,
           COALESCE(s.audience, t.default_audience) AS audience
    FROM public.notification_types t
    LEFT JOIN public.company_notification_settings s
           ON s.company_id = p_company_id AND s.notification_type = t.key
    WHERE t.key = p_type
  ),
  ins AS (
    INSERT INTO public.push_outbox (company_id, profile_id, notification_type, dedupe_key, payload, not_before)
    SELECT p_company_id, sp.profile_id, p_type, p_dedupe, p_payload, COALESCE(p_not_before, now())
    FROM cfg
    JOIN public.staff_profiles sp
      ON sp.company_id = p_company_id AND sp.active AND sp.auth_user_id IS NOT NULL
    WHERE cfg.enabled
      AND sp.profile_id IS DISTINCT FROM p_exclude_profile
      AND public.notification_audience_matches(cfg.audience, sp.role, sp.can_manage, sp.can_clean, sp.can_mechanical)
      AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.profile_id = sp.profile_id)
      AND NOT EXISTS (SELECT 1 FROM public.staff_notification_prefs p
                       WHERE p.profile_id = sp.profile_id AND p_type = ANY (p.muted_types))
    ON CONFLICT (profile_id, dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM ins;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.push_enqueue(uuid, text, text, jsonb, timestamptz, uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. Internal: wake the delivery route now (never raises) ──────────────────
CREATE OR REPLACE FUNCTION public.push_wake_delivery()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'push_deliver_url';
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'push_deliver_secret';
  IF v_url IS NULL OR v_secret IS NULL THEN
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_wake_delivery failed: %', SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.push_wake_delivery() FROM PUBLIC, anon, authenticated;

-- ── 4. Instant: new booking request ──────────────────────────────────────────
-- Never blocks the guest's request: any error is only logged.
CREATE OR REPLACE FUNCTION public.push_on_booking_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    IF public.push_enqueue(
         NEW.company_id, 'new_booking_request', 'new_booking_request:' || NEW.id,
         jsonb_build_object(
           'request_id', NEW.id,
           'guest_name', NEW.guest_name,
           'vehicle_name', (SELECT v.name FROM public.vehicles v WHERE v.id = NEW.vehicle_id AND v.company_id = NEW.company_id),
           'pickup_date', NEW.pickup_date,
           'return_date', NEW.return_date,
           'path', '/staff/requests'
         )) > 0 THEN
      PERFORM public.push_wake_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_booking_request failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_booking_request() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_booking_request ON public.booking_requests;
CREATE TRIGGER trg_push_on_booking_request
  AFTER INSERT ON public.booking_requests
  FOR EACH ROW
  WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION public.push_on_booking_request();

-- ── 5. Instant: booking cancelled (only bookings not yet returned) ───────────
CREATE OR REPLACE FUNCTION public.push_on_booking_cancelled()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    IF NEW.return_at IS NULL OR NEW.return_at >= public.get_company_now(NEW.company_id) THEN
      IF public.push_enqueue(
           NEW.company_id, 'booking_cancelled', 'booking_cancelled:' || NEW.id,
           jsonb_build_object(
             'booking_id', NEW.id,
             'booking_number', NEW.booking_number,
             'customer_name', NEW.customer_name,
             'vehicle_name', (SELECT v.name FROM public.vehicles v WHERE v.id = NEW.vehicle_id AND v.company_id = NEW.company_id),
             'pickup_at', NEW.pickup_at,
             'path', '/staff/bookings/' || NEW.id
           ),
           NULL,
           public.current_staff_profile_id()) > 0 THEN
        PERFORM public.push_wake_delivery();
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push_on_booking_cancelled failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.push_on_booking_cancelled() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_on_booking_cancelled ON public.bookings;
CREATE TRIGGER trg_push_on_booking_cancelled
  AFTER UPDATE OF status ON public.bookings
  FOR EACH ROW
  WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION public.push_on_booking_cancelled();

-- ── 6. Scheduled: request expiring, handover tomorrow, return today, overdue ─
-- The cron job calls it for all companies; staff may call it for their own company only.
CREATE OR REPLACE FUNCTION public.queue_booking_reminder_pushes(p_company_id uuid DEFAULT NULL)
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

  -- Unanswered requests with less than 12 hours left (real clock: expiry is real time).
  FOR r IN
    SELECT br.id, br.company_id, br.guest_name, br.pickup_date, br.return_date, br.expires_at,
           COALESCE(NULLIF(cs.company_timezone, ''), 'UTC') AS tz,
           (SELECT v.name FROM public.vehicles v WHERE v.id = br.vehicle_id AND v.company_id = br.company_id) AS vehicle_name
    FROM public.booking_requests br
    JOIN public.company_settings cs ON cs.id = br.company_id
    WHERE br.status = 'pending'
      AND br.expires_at > now()
      AND br.expires_at <= now() + interval '12 hours'
      AND (p_company_id IS NULL OR br.company_id = p_company_id)
  LOOP
    v_total := v_total + public.push_enqueue(
      r.company_id, 'request_expiring', 'request_expiring:' || r.id,
      jsonb_build_object('request_id', r.id, 'guest_name', r.guest_name, 'vehicle_name', r.vehicle_name,
                         'pickup_date', r.pickup_date, 'return_date', r.return_date,
                         'expires_at', r.expires_at, 'path', '/staff/requests'),
      public.notification_daytime_from(r.tz));
  END LOOP;

  -- Bookings, on the company's (demo-aware) clock.
  FOR r IN
    WITH co AS (
      SELECT cs.id AS company_id,
             COALESCE(NULLIF(cs.company_timezone, ''), 'UTC') AS tz,
             public.get_company_now(cs.id) AS now_at
      FROM public.company_settings cs
      WHERE p_company_id IS NULL OR cs.id = p_company_id
    )
    SELECT ob.id, ob.company_id, ob.booking_number, ob.customer_name, ob.vehicle_name,
           ob.pickup_at, ob.return_at, ob.booking_status, ob.handover_checklist_done,
           ob.return_checklist_done, co.tz, co.now_at
    FROM co
    JOIN public.ops_bookings ob ON ob.company_id = co.company_id
    WHERE ob.booking_status IN ('confirmed','on_rent')
      AND (
        ((ob.pickup_at AT TIME ZONE co.tz)::date = (co.now_at AT TIME ZONE co.tz)::date + 1)
        OR ((ob.return_at AT TIME ZONE co.tz)::date = (co.now_at AT TIME ZONE co.tz)::date)
        OR (ob.return_at < co.now_at - interval '1 hour' AND ob.return_at >= co.now_at - interval '3 days')
      )
  LOOP
    -- Handover tomorrow: from 15:00 local the day before (never at night).
    IF r.booking_status = 'confirmed' AND NOT r.handover_checklist_done
       AND (r.pickup_at AT TIME ZONE r.tz)::date = (r.now_at AT TIME ZONE r.tz)::date + 1 THEN
      v_total := v_total + public.push_enqueue(
        r.company_id, 'handover_tomorrow', 'handover_tomorrow:' || r.id,
        jsonb_build_object('booking_id', r.id, 'booking_number', r.booking_number, 'customer_name', r.customer_name,
                           'vehicle_name', r.vehicle_name, 'pickup_at', r.pickup_at,
                           'path', COALESCE('/staff/checklists/' || (
                             SELECT ci.id FROM public.checklist_instances ci
                             WHERE ci.booking_id = r.id AND ci.company_id = r.company_id
                               AND ci.checklist_type IN ('pickup','handover')
                             ORDER BY ci.created_at DESC LIMIT 1), '/staff/bookings/' || r.id)),
        GREATEST(((now() AT TIME ZONE r.tz)::date + time '15:00') AT TIME ZONE r.tz,
                 public.notification_daytime_from(r.tz)));
    END IF;

    IF NOT r.return_checklist_done THEN
      -- Return today: from 07:00 local.
      IF (r.return_at AT TIME ZONE r.tz)::date = (r.now_at AT TIME ZONE r.tz)::date THEN
        v_total := v_total + public.push_enqueue(
          r.company_id, 'return_today', 'return_today:' || r.id,
          jsonb_build_object('booking_id', r.id, 'booking_number', r.booking_number, 'customer_name', r.customer_name,
                             'vehicle_name', r.vehicle_name, 'return_at', r.return_at,
                             'path', COALESCE('/staff/checklists/' || (
                               SELECT ci.id FROM public.checklist_instances ci
                               WHERE ci.booking_id = r.id AND ci.company_id = r.company_id
                                 AND ci.checklist_type = 'return'
                               ORDER BY ci.created_at DESC LIMIT 1), '/staff/bookings/' || r.id)),
          public.notification_daytime_from(r.tz));
      END IF;

      -- Overdue: return time passed more than an hour ago (last 3 days only).
      IF r.return_at < r.now_at - interval '1 hour' AND r.return_at >= r.now_at - interval '3 days' THEN
        v_total := v_total + public.push_enqueue(
          r.company_id, 'overdue_return', 'overdue_return:' || r.id,
          jsonb_build_object('booking_id', r.id, 'booking_number', r.booking_number, 'customer_name', r.customer_name,
                             'vehicle_name', r.vehicle_name, 'return_at', r.return_at,
                             'path', '/staff/bookings/' || r.id),
          public.notification_daytime_from(r.tz));
      END IF;
    END IF;
  END LOOP;

  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_booking_reminder_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_booking_reminder_pushes(uuid) TO authenticated;

-- ── 7. Stale check ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.push_still_relevant(p_type text, p_payload jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_type = 'missed_handover' THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status IN ('confirmed','on_rent') AND NOT ob.handover_checklist_done)
    WHEN p_type = 'handover_tomorrow' THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status = 'confirmed' AND NOT ob.handover_checklist_done)
    WHEN p_type IN ('return_today','overdue_return') THEN EXISTS (
      SELECT 1 FROM public.ops_bookings ob
      WHERE ob.id = (p_payload->>'booking_id')::uuid
        AND ob.booking_status IN ('confirmed','on_rent') AND NOT ob.return_checklist_done)
    WHEN p_type IN ('new_booking_request','request_expiring') THEN EXISTS (
      SELECT 1 FROM public.booking_requests br
      WHERE br.id = (p_payload->>'request_id')::uuid AND br.status = 'pending')
    WHEN p_type = 'booking_cancelled' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = (p_payload->>'booking_id')::uuid AND b.status = 'cancelled')
    ELSE true
  END
$$;
REVOKE ALL ON FUNCTION public.push_still_relevant(text, jsonb) FROM PUBLIC, anon, authenticated;

-- Marks queued pushes whose reason is gone as skipped. Delivery runs it for all companies;
-- staff may run it for their own company only.
CREATE OR REPLACE FUNCTION public.skip_stale_pushes(p_company_id uuid DEFAULT NULL)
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

  UPDATE public.push_outbox o
  SET status = 'skipped', sent_at = now(), last_error = 'stale'
  WHERE o.status = 'queued'
    AND (p_company_id IS NULL OR o.company_id = p_company_id)
    AND NOT public.push_still_relevant(o.notification_type, o.payload);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.skip_stale_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.skip_stale_pushes(uuid) TO authenticated;

-- ── 8. claim_push_batch: as in 102, plus the stale check first ───────────────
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

  PERFORM public.skip_stale_pushes(NULL);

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

-- ── 9. The job: as in 102, plus the booking reminders ────────────────────────
CREATE OR REPLACE FUNCTION public.run_push_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_missed_handover_pushes(NULL);
  PERFORM public.queue_booking_reminder_pushes(NULL);

  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';

  IF EXISTS (SELECT 1 FROM public.push_outbox
              WHERE status IN ('queued','sending') AND not_before <= now()) THEN
    PERFORM public.push_wake_delivery();
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_push_notifications() FROM PUBLIC, anon, authenticated;

COMMIT;
