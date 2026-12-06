-- Migration 120: guest portal PR 2: trip info (arrival details, co-driver link, mileage)
--
-- 1. company_settings: mileage_km_per_day (km included per rental day; NULL = not shown),
--    mileage_extra_km_price (price per extra km, in booking_currency; NULL = not shown),
--    guest_arrival_form_enabled (the company asks guests for their arrival details; off by default).
-- 2. bookings.guest_group_token: a second, read-only guest link for co-drivers. NULL until the main
--    guest makes one; the main guest can reset it (the old link stops working).
-- 3. booking_arrival_details: one row per booking (arrival time, how they arrive, flight / train
--    number, parking, note). Staff of the company read it; guests write only through
--    guest_save_arrival() with the main link, until pickup.
-- 4. get_guest_booking (live definition from 086) and get_guest_trip_status (live definition from
--    110) also open with the co-driver link. With that link the renter's email and phone are empty.
--    Check-in (guest_get_checkin / guest_save_checkin) stays main-link only (unchanged).
-- 5. get_guest_trip_info(code, token): access ('owner' / 'group'), mileage, handover odometer,
--    arrival details and form switch, and (main link only) the co-driver link token.
--    guest_save_arrival(code, token, details) and guest_group_link(code, token, reset): main link only.
--
-- Insurance summary: no DB change (guest_content_i18n.<LANG>.insurance_summary, readable as before).
-- No service-role key. Rollback: supabase/rollback/120_rollback.sql

BEGIN;

-- ── 1. Settings ──────────────────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN mileage_km_per_day         integer      CHECK (mileage_km_per_day IS NULL OR mileage_km_per_day BETWEEN 1 AND 5000),
  ADD COLUMN mileage_extra_km_price     numeric(8,2) CHECK (mileage_extra_km_price IS NULL OR mileage_extra_km_price BETWEEN 0 AND 1000),
  ADD COLUMN guest_arrival_form_enabled boolean      NOT NULL DEFAULT false;

-- ── 2. Co-driver link ────────────────────────────────────────────────────────
ALTER TABLE public.bookings
  ADD COLUMN guest_group_token uuid;
CREATE UNIQUE INDEX bookings_guest_group_token ON public.bookings (guest_group_token) WHERE guest_group_token IS NOT NULL;

-- ── 3. Arrival details ───────────────────────────────────────────────────────
CREATE TABLE public.booking_arrival_details (
  booking_id    uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  arrival_time  time,
  transport     text CHECK (transport IS NULL OR transport IN ('car', 'taxi', 'train', 'plane', 'other')),
  transport_ref text CHECK (transport_ref IS NULL OR char_length(transport_ref) <= 50),
  needs_parking boolean NOT NULL DEFAULT false,
  note          text CHECK (note IS NULL OR char_length(note) <= 1000),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_arrival_details_company ON public.booking_arrival_details (company_id);

ALTER TABLE public.booking_arrival_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_arrival_details FROM anon;
CREATE POLICY booking_arrival_details_staff_select ON public.booking_arrival_details
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 4a. get_guest_booking: + the co-driver link (086 definition otherwise unchanged) ─
CREATE OR REPLACE FUNCTION public.get_guest_booking(p_code text, p_token uuid)
 RETURNS TABLE(status text, vehicle_id uuid, booking_number text, pickup_at timestamp with time zone, return_at timestamp with time zone, notes text, customer_name text, customer_email text, customer_phone text, company_id uuid, company_name text, logo_url text, primary_color text, secondary_color text, accent_color text, staff_metadata jsonb, supplementary_evidence_photos jsonb)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    b.status::TEXT,
    b.vehicle_id,
    b.booking_number::TEXT,
    b.pickup_at,
    b.return_at,
    b.notes,
    b.customer_name::TEXT,
    -- 120: co-drivers don't get the renter's contact details.
    CASE WHEN b.guest_access_token = p_token THEN b.customer_email::TEXT END,
    CASE WHEN b.guest_access_token = p_token THEN b.customer_phone::TEXT END,
    b.company_id,
    c.name::TEXT           AS company_name,
    c.logo_url,
    c.primary_color::TEXT,
    c.secondary_color::TEXT,
    c.accent_color::TEXT,
    b.staff_metadata,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'checklist_type', ci.checklist_type,
            'photo_group',    a.photo_group,
            'photo_path',     a.photo_path,
            'created_at',     a.created_at
          )
          ORDER BY a.created_at
        )
        FROM public.checklist_completion_activity a
        JOIN public.checklist_instances ci ON ci.id = a.checklist_instance_id
        WHERE ci.booking_id = b.id
          AND a.kind = 'photo'
          AND a.photo_group IN ('general', 'damage')
      ),
      '[]'::jsonb
    ) AS supplementary_evidence_photos
  FROM public.bookings b
  JOIN public.companies c ON c.id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND (b.guest_access_token = p_token OR b.guest_group_token = p_token);
$function$;
REVOKE ALL ON FUNCTION public.get_guest_booking(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_booking(text, uuid) TO anon, authenticated, service_role;

-- ── 4b. get_guest_trip_status: + the co-driver link (110 definition otherwise unchanged) ─
CREATE OR REPLACE FUNCTION public.get_guest_trip_status(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'status',            b.status::text,
    'digital_contracts', public.company_has_addon(b.company_id, 'digital_contracts'),
    'checked_in',        EXISTS (
                           SELECT 1 FROM public.booking_renters r
                            WHERE r.booking_id = b.id AND r.company_id = b.company_id
                              AND (r.submitted_at IS NOT NULL OR r.verified_at IS NOT NULL)),
    'contract_signed',   EXISTS (
                           SELECT 1 FROM public.contracts c
                            WHERE c.booking_id = b.id AND c.company_id = b.company_id AND c.status = 'signed'),
    'invoice_sent',      coalesce(b.balance_invoice_sent, false),
    'park4night',        coalesce((SELECT s.guest_park4night_enabled FROM public.company_settings s WHERE s.id = b.company_id), false)
  )
  FROM public.bookings b
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND (b.guest_access_token = p_token OR b.guest_group_token = p_token);
$$;
REVOKE ALL ON FUNCTION public.get_guest_trip_status(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_trip_status(text, uuid) TO anon, authenticated;

-- ── 5a. get_guest_trip_info ──────────────────────────────────────────────────
CREATE FUNCTION public.get_guest_trip_info(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'access', CASE WHEN b.guest_access_token = p_token THEN 'owner' ELSE 'group' END,
    'mileage', jsonb_build_object(
      'km_per_day',     s.mileage_km_per_day,
      'extra_km_price', s.mileage_extra_km_price,
      'currency',       coalesce(s.booking_currency, 'EUR'),
      'days',           CASE WHEN b.pickup_at IS NULL OR b.return_at IS NULL THEN NULL
                             ELSE greatest(1, (b.return_at::date - b.pickup_at::date)
                                              + CASE WHEN coalesce(s.booking_price_unit, 'night') = 'day' THEN 1 ELSE 0 END) END,
      'handover_km',    CASE WHEN (b.staff_metadata -> 'handover_vehicle_data' ->> 'km') ~ '^[0-9]{1,7}$'
                             THEN (b.staff_metadata -> 'handover_vehicle_data' ->> 'km')::int END),
    'arrival_enabled', coalesce(s.guest_arrival_form_enabled, false),
    'arrival', CASE WHEN b.guest_access_token = p_token THEN (
                 SELECT jsonb_build_object('arrival_time', to_char(a.arrival_time, 'HH24:MI'), 'transport', a.transport,
                                           'transport_ref', a.transport_ref, 'needs_parking', a.needs_parking,
                                           'note', a.note, 'updated_at', a.updated_at)
                   FROM public.booking_arrival_details a
                  WHERE a.booking_id = b.id AND a.company_id = b.company_id) END,
    'arrival_locked', b.status::text = 'cancelled' OR b.pickup_at < now(),
    'group_token', CASE WHEN b.guest_access_token = p_token THEN b.guest_group_token END
  )
  FROM public.bookings b
  LEFT JOIN public.company_settings s ON s.id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND (b.guest_access_token = p_token OR b.guest_group_token = p_token);
$$;
REVOKE ALL ON FUNCTION public.get_guest_trip_info(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_trip_info(text, uuid) TO anon, authenticated;

-- ── 5b. guest_save_arrival (main link only, until pickup) ────────────────────
CREATE FUNCTION public.guest_save_arrival(p_code text, p_token uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b       record;
  v_time    time;
  v_trans   text := nullif(btrim(coalesce(p_details->>'transport', '')), '');
  v_ref     text := nullif(btrim(coalesce(p_details->>'transport_ref', '')), '');
  v_note    text := nullif(btrim(coalesce(p_details->>'note', '')), '');
  v_raw     text := nullif(btrim(coalesce(p_details->>'arrival_time', '')), '');
BEGIN
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT coalesce((SELECT s.guest_arrival_form_enabled FROM public.company_settings s WHERE s.id = v_b.company_id), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  IF v_b.status = 'cancelled' OR v_b.pickup_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'locked');
  END IF;
  IF p_details IS NULL OR jsonb_typeof(p_details) <> 'object' OR char_length(p_details::text) > 3000
     OR (v_raw IS NOT NULL AND v_raw !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
     OR (v_trans IS NOT NULL AND v_trans NOT IN ('car', 'taxi', 'train', 'plane', 'other'))
     OR char_length(coalesce(v_ref, '')) > 50 OR char_length(coalesce(v_note, '')) > 1000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  v_time := v_raw::time;

  INSERT INTO public.booking_arrival_details (booking_id, company_id, arrival_time, transport, transport_ref, needs_parking, note, updated_at)
  VALUES (v_b.id, v_b.company_id, v_time, v_trans, v_ref, coalesce((p_details->>'needs_parking')::boolean, false), v_note, now())
  ON CONFLICT (booking_id) DO UPDATE
    SET arrival_time = EXCLUDED.arrival_time, transport = EXCLUDED.transport, transport_ref = EXCLUDED.transport_ref,
        needs_parking = EXCLUDED.needs_parking, note = EXCLUDED.note, updated_at = now();
  RETURN jsonb_build_object('ok', true);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
END;
$$;
REVOKE ALL ON FUNCTION public.guest_save_arrival(text, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_save_arrival(text, uuid, jsonb) TO anon, authenticated;

-- ── 5c. guest_group_link (main link only): make the co-driver link, or reset it ─
CREATE FUNCTION public.guest_group_link(p_code text, p_token uuid, p_reset boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id    uuid;
  v_group uuid;
BEGIN
  SELECT b.id, b.guest_group_token INTO v_id, v_group
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token
     AND b.status::text <> 'cancelled';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_group IS NULL OR coalesce(p_reset, false) THEN
    v_group := gen_random_uuid();
    UPDATE public.bookings SET guest_group_token = v_group WHERE id = v_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'token', v_group);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_group_link(text, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_group_link(text, uuid, boolean) TO anon, authenticated;

COMMIT;
