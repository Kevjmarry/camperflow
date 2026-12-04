-- Rollback for migration 105: restores the live state before 105.
-- submit_booking_request is restored verbatim from migration 101 (its last definition before 105;
-- 102-104 did not touch it).
--
-- WARNING: this drops legal_documents and terms_acceptances, so the record of which guest
-- accepted which T&C version is lost. Export both tables first if any real requests used them.
-- The storage bucket legal-documents and its PDFs are KEPT on purpose; only the upload policy goes.

BEGIN;

DROP FUNCTION IF EXISTS public.mark_terms_emailed(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.get_widget_terms(uuid, text);
DROP FUNCTION IF EXISTS public.publish_terms_version(text, text, text, text);
DROP FUNCTION IF EXISTS public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text);

CREATE FUNCTION public.submit_booking_request(
  p_company_id      uuid,
  p_vehicle_id      uuid,
  p_pickup_date     date,
  p_return_date     date,
  p_guest_name      text,
  p_guest_email     text,
  p_guest_phone     text  DEFAULT NULL,
  p_message         text  DEFAULT NULL,
  p_locale          text  DEFAULT 'en',
  p_extras          jsonb DEFAULT '{}'::jsonb,
  p_package_id      uuid  DEFAULT NULL,
  p_estimated_total numeric DEFAULT NULL,
  p_source          text  DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings record;
  v_tz       text;
  v_today    date;
  v_email    text := lower(btrim(coalesce(p_guest_email, '')));
  v_name     text := btrim(coalesce(p_guest_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_guest_phone, '')), '');
  v_message  text := nullif(btrim(coalesce(p_message, '')), '');
  v_id       uuid;
  v_token    uuid;
BEGIN
  SELECT cs.booking_requests_enabled, cs.widget_public_enabled, cs.widget_vehicle_ids,
         cs.company_timezone, cs.booking_currency
    INTO v_settings
    FROM public.company_settings cs
   WHERE cs.id = p_company_id;

  IF NOT FOUND OR NOT v_settings.booking_requests_enabled OR NOT v_settings.widget_public_enabled
     OR NOT public.company_has_addon(p_company_id, 'online_booking') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.vehicles v
     WHERE v.id = p_vehicle_id AND v.company_id = p_company_id
       AND (v_settings.widget_vehicle_ids IS NULL
            OR cardinality(v_settings.widget_vehicle_ids) = 0
            OR v.id = ANY (v_settings.widget_vehicle_ids))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_vehicle');
  END IF;

  -- Input
  v_tz := coalesce(nullif(v_settings.company_timezone, ''), 'UTC');
  BEGIN
    v_today := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN others THEN
    v_today := (now() AT TIME ZONE 'UTC')::date;
    v_tz := 'UTC';
  END;

  IF p_pickup_date IS NULL OR p_return_date IS NULL
     OR p_return_date <= p_pickup_date
     OR p_pickup_date < v_today
     OR p_return_date - p_pickup_date > 365 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_dates');
  END IF;

  IF char_length(v_name) NOT BETWEEN 1 AND 200
     OR char_length(v_email) > 254 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR char_length(coalesce(v_phone, '')) > 50
     OR char_length(coalesce(v_message, '')) > 2000
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 2000
     OR (p_estimated_total IS NOT NULL AND (p_estimated_total < 0 OR p_estimated_total > 99999999))
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF p_package_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.booking_charges c
     WHERE c.id = p_package_id AND c.company_id = p_company_id AND c.kind = 'package' AND c.active
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- One request at a time per vehicle while we check and insert.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_vehicle_id::text, 97));

  -- Stale pending requests stop holding dates.
  UPDATE public.booking_requests
     SET status = 'expired', updated_at = now()
   WHERE vehicle_id = p_vehicle_id AND status = 'pending' AND expires_at <= now();

  -- Spam limits.
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.status = 'pending'
         AND lower(r.guest_email) = v_email) >= 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.created_at > now() - interval '1 hour') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  -- Dates free? Bookings: pickup day up to (not including) the return day.
  -- Vehicle blocks: every day they touch.
  IF EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.company_id = p_company_id AND b.vehicle_id = p_vehicle_id
       AND b.status <> 'cancelled'
       AND daterange((b.pickup_at AT TIME ZONE v_tz)::date,
                     greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1), '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.vehicle_blocks k
     WHERE k.company_id = p_company_id AND k.vehicle_id = p_vehicle_id
       AND daterange((k.start_at AT TIME ZONE v_tz)::date,
                     ((k.end_at - interval '1 microsecond') AT TIME ZONE v_tz)::date + 1, '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.booking_requests r
     WHERE r.vehicle_id = p_vehicle_id AND r.status IN ('pending', 'confirmed')
       AND daterange(r.pickup_date, r.return_date, '[)') && daterange(p_pickup_date, p_return_date, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  END IF;

  INSERT INTO public.booking_requests (
    company_id, vehicle_id, pickup_date, return_date, guest_name, guest_email, guest_phone,
    message, locale, extras, package_id, estimated_total, currency, source
  ) VALUES (
    p_company_id, p_vehicle_id, p_pickup_date, p_return_date, v_name, v_email, v_phone,
    v_message, p_locale, p_extras, p_package_id, round(p_estimated_total, 2),
    CASE WHEN p_estimated_total IS NULL THEN NULL ELSE v_settings.booking_currency END,
    left(nullif(btrim(coalesce(p_source, '')), ''), 500)
  )
  RETURNING id, notify_token INTO v_id, v_token;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token);
EXCEPTION
  WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
END;
$$;
REVOKE ALL ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text) TO anon, authenticated;

DROP POLICY IF EXISTS "Managers upload own company legal documents" ON storage.objects;

DROP TABLE IF EXISTS public.terms_acceptances;
DROP TABLE IF EXISTS public.legal_documents;
DROP FUNCTION IF EXISTS public.legal_documents_immutable();

COMMIT;
