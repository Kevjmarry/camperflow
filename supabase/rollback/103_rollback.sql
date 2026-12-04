-- Rollback for migration 103: restores the live state before 103 (= migration 102).
-- claim_push_batch and run_push_notifications get their 102 definitions back (copied
-- verbatim from 102). The six new types are deleted, which also deletes their company
-- settings and queued pushes (ON DELETE CASCADE). Muted-type entries for them stay in
-- staff_notification_prefs.muted_types; they are harmless.

BEGIN;

DROP TRIGGER IF EXISTS trg_push_on_booking_request ON public.booking_requests;
DROP TRIGGER IF EXISTS trg_push_on_booking_cancelled ON public.bookings;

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

DROP FUNCTION IF EXISTS public.skip_stale_pushes(uuid);
DROP FUNCTION IF EXISTS public.push_still_relevant(text, jsonb);
DROP FUNCTION IF EXISTS public.queue_booking_reminder_pushes(uuid);
DROP FUNCTION IF EXISTS public.push_on_booking_cancelled();
DROP FUNCTION IF EXISTS public.push_on_booking_request();
DROP FUNCTION IF EXISTS public.push_wake_delivery();
DROP FUNCTION IF EXISTS public.push_enqueue(uuid, text, text, jsonb, timestamptz, uuid);

DELETE FROM public.notification_types
WHERE key IN ('new_booking_request','request_expiring','handover_tomorrow','return_today','overdue_return','booking_cancelled');

COMMIT;
