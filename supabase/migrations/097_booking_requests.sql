-- Migration 097: booking requests (booking system, PR 4 of 7)
--
-- What it adds:
--   - company_settings.booking_requests_enabled (default false): the company's switch for
--     request-to-book in the widget. Off = the widget keeps the old enquiry form. Hidden from
--     anon (091 grants anon a column list). The toggle in the app comes with PR 5.
--   - booking_requests: a guest's request for one vehicle and dates. Status pending →
--     confirmed / declined (staff, PR 6), expired (48h without an answer) or cancelled.
--     Pending and confirmed requests hold their dates: two of them can never overlap for the
--     same vehicle (exclusion constraint). Dates are whole days, return day exclusive, so a
--     guest can return on the day the next one picks up.
--   - submit_booking_request(...): the ONLY way in for guests (anon). Checks the company has
--     requests switched on, the vehicle belongs to it and is shown in the widget, the input
--     is sane, the dates are free (no other request, no booking, no vehicle block) and the
--     spam limits (2 pending requests per email per company, 20 new requests per company per
--     hour). Expires the vehicle's stale pending requests first. Returns
--     { ok: true, id, token } or { ok: false, error }.
--   - claim_booking_request_notification(id, token): used once by the API route right after
--     submitting, to get what the two emails need (company name and notification address,
--     vehicle name). Needs the request's secret token, works once, only within 15 minutes.
--
-- Access: staff read their own company's requests; admins (current_staff_can_manage) update
-- and delete them. Nobody inserts directly; anon has no table access at all.
--
-- Rollback: supabase/rollback/097_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS booking_requests_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE public.booking_requests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  vehicle_id       uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  pickup_date      date NOT NULL,
  return_date      date NOT NULL,
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'confirmed', 'declined', 'expired', 'cancelled')),
  guest_name       text NOT NULL CHECK (char_length(btrim(guest_name)) BETWEEN 1 AND 200),
  guest_email      text NOT NULL CHECK (char_length(guest_email) <= 254 AND guest_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  guest_phone      text CHECK (guest_phone IS NULL OR char_length(guest_phone) <= 50),
  message          text CHECK (message IS NULL OR char_length(message) <= 2000),
  locale           text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'de', 'sk', 'pl', 'cs')),
  extras           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(extras) = 'object'),
  package_id       uuid REFERENCES public.booking_charges(id) ON DELETE SET NULL,
  estimated_total  numeric(10,2) CHECK (estimated_total IS NULL OR estimated_total >= 0),
  currency         text CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  source           text CHECK (source IS NULL OR char_length(source) <= 500),
  notify_token     uuid NOT NULL DEFAULT gen_random_uuid(),
  notified_at      timestamptz,
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '48 hours',
  decided_at       timestamptz,
  decided_by       uuid,
  booking_id       uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_requests_dates CHECK (return_date > pickup_date),
  CONSTRAINT booking_requests_no_overlap EXCLUDE USING gist (
    vehicle_id WITH =,
    daterange(pickup_date, return_date, '[)') WITH &&
  ) WHERE (status IN ('pending', 'confirmed'))
);

CREATE INDEX booking_requests_company_status_idx ON public.booking_requests (company_id, status, created_at DESC);
CREATE INDEX booking_requests_email_idx ON public.booking_requests (company_id, lower(guest_email)) WHERE status = 'pending';

ALTER TABLE public.booking_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.booking_requests FROM anon, authenticated;
GRANT SELECT, UPDATE, DELETE ON public.booking_requests TO authenticated;

CREATE POLICY booking_requests_select ON public.booking_requests
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY booking_requests_update ON public.booking_requests
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY booking_requests_delete ON public.booking_requests
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- ── submit_booking_request ───────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.submit_booking_request(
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

  IF NOT FOUND OR NOT v_settings.booking_requests_enabled OR NOT v_settings.widget_public_enabled THEN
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

-- ── claim_booking_request_notification ───────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_booking_request_notification(p_request_id uuid, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req record;
  v_out jsonb;
BEGIN
  UPDATE public.booking_requests r
     SET notified_at = now(), updated_at = now()
   WHERE r.id = p_request_id AND r.notify_token = p_token
     AND r.notified_at IS NULL AND r.created_at > now() - interval '15 minutes'
  RETURNING r.company_id, r.vehicle_id INTO v_req;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
           'company_name', coalesce(nullif(btrim(cs.name), ''), c.name),
           'notify_email', coalesce(nullif(btrim(cs.widget_request_email), ''), c.email),
           'vehicle_name', v.name)
    INTO v_out
    FROM public.companies c
    LEFT JOIN public.company_settings cs ON cs.id = c.id
    LEFT JOIN public.vehicles v ON v.id = v_req.vehicle_id AND v.company_id = c.id
   WHERE c.id = v_req.company_id;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_booking_request_notification(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_booking_request_notification(uuid, uuid) TO anon, authenticated;

COMMIT;
