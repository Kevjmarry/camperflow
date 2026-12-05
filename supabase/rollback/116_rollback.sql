-- Rollback of migration 116 (extras stock and availability).
-- Restores submit_booking_request as migration 112 defined it (the live definition before 116),
-- then removes the functions, trigger, tables and columns 116 added.
-- Note: stock settings, units and all equipment holds are lost.

BEGIN;

CREATE OR REPLACE FUNCTION public.submit_booking_request(
  p_company_id        uuid,
  p_vehicle_id        uuid,
  p_pickup_date       date,
  p_return_date       date,
  p_guest_name        text,
  p_guest_email       text,
  p_guest_phone       text  DEFAULT NULL,
  p_message           text  DEFAULT NULL,
  p_locale            text  DEFAULT 'en',
  p_extras            jsonb DEFAULT '{}'::jsonb,
  p_package_id        uuid  DEFAULT NULL,
  p_estimated_total   numeric DEFAULT NULL,
  p_source            text  DEFAULT NULL,
  p_terms_document_id uuid  DEFAULT NULL,
  p_ip                text  DEFAULT NULL,
  p_user_agent        text  DEFAULT NULL,
  p_adults            integer DEFAULT NULL,
  p_children          integer DEFAULT NULL,
  p_package_skip      jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings record;
  v_terms    record;
  v_terms_id uuid;
  v_tz       text;
  v_today    date;
  v_seats    smallint;
  v_email    text := lower(btrim(coalesce(p_guest_email, '')));
  v_name     text := btrim(coalesce(p_guest_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_guest_phone, '')), '');
  v_message  text := nullif(btrim(coalesce(p_message, '')), '');
  v_skip     jsonb := coalesce(p_package_skip, '[]'::jsonb);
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

  SELECT v.seats INTO v_seats
    FROM public.vehicles v
   WHERE v.id = p_vehicle_id AND v.company_id = p_company_id
     AND (v_settings.widget_vehicle_ids IS NULL
          OR cardinality(v_settings.widget_vehicle_ids) = 0
          OR v.id = ANY (v_settings.widget_vehicle_ids));
  IF NOT FOUND THEN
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

  -- Package choices must be a JSON array (checked first: the array functions below fail on anything else).
  IF jsonb_typeof(v_skip) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF char_length(v_name) NOT BETWEEN 1 AND 200
     OR char_length(v_email) > 254 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR char_length(coalesce(v_phone, '')) > 50
     OR char_length(coalesce(v_message, '')) > 2000
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 2000
     OR (p_estimated_total IS NOT NULL AND (p_estimated_total < 0 OR p_estimated_total > 99999999))
     -- Guests (112): adults 1–99, children 0–99 and only with adults.
     OR (p_adults IS NOT NULL AND p_adults NOT BETWEEN 1 AND 99)
     OR (p_children IS NOT NULL AND (p_children NOT BETWEEN 0 AND 99 OR p_adults IS NULL))
     -- Package choices (112): a short list of catalogue ids, only with a package.
     OR jsonb_array_length(v_skip) > 30 OR char_length(v_skip::text) > 2000
     OR (jsonb_array_length(v_skip) > 0 AND p_package_id IS NULL)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_skip) s WHERE jsonb_typeof(s) <> 'string')
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF p_adults IS NOT NULL AND v_seats IS NOT NULL AND p_adults + coalesce(p_children, 0) > v_seats THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_guests');
  END IF;

  IF p_package_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.booking_charges c
     WHERE c.id = p_package_id AND c.company_id = p_company_id AND c.kind = 'package' AND c.active
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- Terms (105): once the company has published terms, the request must accept a current version.
  IF EXISTS (SELECT 1 FROM public.legal_documents d
              WHERE d.company_id = p_company_id AND d.kind = 'terms' AND d.retired_at IS NULL) THEN
    IF p_terms_document_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_required');
    END IF;
    SELECT d.id, d.sha256, d.version, d.locale, d.title, d.storage_path
      INTO v_terms
      FROM public.legal_documents d
     WHERE d.id = p_terms_document_id AND d.company_id = p_company_id
       AND d.kind = 'terms' AND d.retired_at IS NULL;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_outdated');
    END IF;
    v_terms_id := v_terms.id;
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
    message, locale, extras, package_id, estimated_total, currency, source,
    adults, children, package_skip
  ) VALUES (
    p_company_id, p_vehicle_id, p_pickup_date, p_return_date, v_name, v_email, v_phone,
    v_message, p_locale, p_extras, p_package_id, round(p_estimated_total, 2),
    CASE WHEN p_estimated_total IS NULL THEN NULL ELSE v_settings.booking_currency END,
    left(nullif(btrim(coalesce(p_source, '')), ''), 500),
    p_adults, CASE WHEN p_adults IS NULL THEN NULL ELSE coalesce(p_children, 0) END, v_skip
  )
  RETURNING id, notify_token INTO v_id, v_token;

  IF v_terms_id IS NOT NULL THEN
    INSERT INTO public.terms_acceptances (
      company_id, booking_request_id, legal_document_id, document_sha256,
      guest_email, guest_name, locale, ip, user_agent
    ) VALUES (
      p_company_id, v_id, v_terms.id, v_terms.sha256, v_email, v_name, p_locale,
      left(nullif(btrim(coalesce(p_ip, '')), ''), 100),
      left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500)
    );
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token,
      'terms', jsonb_build_object('id', v_terms.id, 'version', v_terms.version, 'locale', v_terms.locale,
                                  'title', v_terms.title, 'storage_path', v_terms.storage_path));
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token);
EXCEPTION
  WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
END;
$$;
REVOKE ALL ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text, integer, integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text, integer, integer, jsonb) TO anon, authenticated;

DROP TRIGGER IF EXISTS equipment_holds_follow_booking ON public.bookings;
DROP FUNCTION IF EXISTS public.equipment_holds_follow_booking();
DROP FUNCTION IF EXISTS public.swap_equipment_unit(uuid, uuid);
DROP FUNCTION IF EXISTS public.reserve_booking_equipment(uuid, jsonb, uuid, jsonb, integer, integer, text);
DROP FUNCTION IF EXISTS public.check_widget_equipment(uuid, date, date, jsonb, uuid, jsonb, integer, integer);
DROP FUNCTION IF EXISTS public.equipment_units(uuid, date, date);
DROP FUNCTION IF EXISTS public.equipment_request_period(uuid, date, date);
DROP FUNCTION IF EXISTS public.equipment_reserve(uuid, uuid, uuid, jsonb, timestamptz, timestamptz, boolean, text, uuid);
DROP FUNCTION IF EXISTS public.equipment_usage(uuid, text, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.equipment_demand(uuid, jsonb, uuid, jsonb, integer, integer);
DROP FUNCTION IF EXISTS public.equipment_cleanup(uuid);

DROP TABLE IF EXISTS public.equipment_holds;
DROP TABLE IF EXISTS public.extra_units;

ALTER TABLE public.extras
  DROP COLUMN IF EXISTS package_window_days,
  DROP COLUMN IF EXISTS standalone_window_days,
  DROP COLUMN IF EXISTS package_reserved,
  DROP COLUMN IF EXISTS turnaround_minutes,
  DROP COLUMN IF EXISTS stock_quantity;

-- btree_gist is left installed (harmless; other objects may use it).

COMMIT;
