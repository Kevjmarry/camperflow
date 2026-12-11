-- Migration 156: an accepted booking request is linked to the guest's client record
--
-- confirm_booking_request (099) created the booking without customer_id, so guests who booked
-- through the widget never appeared under Clients (no profile, no repeat-guest offers, no
-- do-not-contact match). Re-created from its live definition (099); the only change: before the
-- booking is inserted, the client is found (same company: e-mail, case-insensitive; else name +
-- phone) or created (when there is an e-mail or phone), and its id is saved on the booking.
-- Still SECURITY INVOKER (staff RLS applies) and scoped to current_staff_company_id().
-- Grants unchanged. No service-role key.
--
-- Rollback: supabase/rollback/156_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.confirm_booking_request(
  p_request_id uuid,
  p_price      numeric DEFAULT NULL,
  p_note       text    DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_req       public.booking_requests%ROWTYPE;
  v_settings  record;
  v_tz        text;
  v_pickup_at timestamptz;
  v_return_at timestamptz;
  v_number    text;
  v_booking   uuid;
  v_note      text := nullif(btrim(coalesce(p_note, '')), '');
  -- 156: the guest's client record (same company), found or created
  v_customer  uuid;
  v_c_email   text;
  v_c_name    text;
  v_c_phone   text;
BEGIN
  IF NOT public.current_staff_can_manage() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_permission');
  END IF;

  SELECT * INTO v_req
    FROM public.booking_requests
   WHERE id = p_request_id AND company_id = public.current_staff_company_id()
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_pending');
  END IF;
  IF v_req.expires_at <= now() THEN
    UPDATE public.booking_requests SET status = 'expired', updated_at = now() WHERE id = v_req.id;
    RETURN jsonb_build_object('ok', false, 'error', 'expired');
  END IF;
  IF p_price IS NOT NULL AND (p_price < 0 OR p_price > 99999999) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_price');
  END IF;
  IF char_length(coalesce(v_note, '')) > 2000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  SELECT cs.company_timezone, cs.pickup_time, cs.dropoff_time
    INTO v_settings
    FROM public.company_settings cs
   WHERE cs.id = v_req.company_id;
  v_tz := coalesce(nullif(v_settings.company_timezone, ''), 'UTC');
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN others THEN
    v_tz := 'UTC';
  END;

  -- Still free? (A booking may have been added by staff or a calendar import meanwhile.)
  IF EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.company_id = v_req.company_id AND b.vehicle_id = v_req.vehicle_id
       AND b.status <> 'cancelled'
       AND daterange((b.pickup_at AT TIME ZONE v_tz)::date,
                     greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1), '[)')
           && daterange(v_req.pickup_date, v_req.return_date, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  END IF;

  v_pickup_at := (v_req.pickup_date + coalesce(v_settings.pickup_time::time, time '15:00')) AT TIME ZONE v_tz;
  v_return_at := (v_req.return_date + coalesce(v_settings.dropoff_time::time, time '10:00')) AT TIME ZONE v_tz;
  IF v_return_at <= v_pickup_at THEN
    v_return_at := v_pickup_at + interval '1 hour';
  END IF;

  v_number := 'BK-' || to_char(now() AT TIME ZONE v_tz, 'YYYYMMDD') || '-'
              || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 4));

  -- 156: link the booking to the guest's client record, like Import does: e-mail first, then
  -- name + phone, otherwise a new client. Same company only.
  v_c_email := nullif(lower(btrim(coalesce(v_req.guest_email, ''))), '');
  v_c_name  := nullif(btrim(coalesce(v_req.guest_name, '')), '');
  v_c_phone := nullif(btrim(coalesce(v_req.guest_phone, '')), '');
  IF v_c_email IS NOT NULL THEN
    SELECT c.id INTO v_customer FROM public.customers c
     WHERE c.company_id = v_req.company_id AND lower(btrim(c.email)) = v_c_email
     ORDER BY c.created_at LIMIT 1;
  END IF;
  IF v_customer IS NULL AND v_c_name IS NOT NULL AND v_c_phone IS NOT NULL THEN
    SELECT c.id INTO v_customer FROM public.customers c
     WHERE c.company_id = v_req.company_id AND c.full_name = v_c_name AND c.phone = v_c_phone
     ORDER BY c.created_at LIMIT 1;
  END IF;
  IF v_customer IS NULL AND (v_c_email IS NOT NULL OR v_c_phone IS NOT NULL) THEN
    BEGIN
      INSERT INTO public.customers (company_id, full_name, email, phone)
      VALUES (v_req.company_id, v_c_name, v_c_email, v_c_phone)
      RETURNING id INTO v_customer;
    EXCEPTION WHEN others THEN
      v_customer := NULL; -- never block confirming a request: the booking is then just not linked
    END;
  END IF;

  INSERT INTO public.bookings (
    company_id, booking_number, status, pickup_at, return_at, vehicle_id,
    customer_name, customer_phone, customer_email, notes, staff_metadata, customer_id
  ) VALUES (
    v_req.company_id, v_number, 'confirmed', v_pickup_at, v_return_at, v_req.vehicle_id,
    v_req.guest_name, coalesce(v_req.guest_phone, ''), v_req.guest_email, v_req.message,
    jsonb_build_object('booking_request', jsonb_build_object(
      'request_id',      v_req.id,
      'extras',          v_req.extras,
      'package_id',      v_req.package_id,
      'estimated_total', v_req.estimated_total,
      'final_price',     round(p_price, 2),
      'currency',        v_req.currency,
      'locale',          v_req.locale)),
    v_customer
  )
  RETURNING id INTO v_booking;

  UPDATE public.booking_requests
     SET status      = 'confirmed',
         final_price = round(p_price, 2),
         staff_note  = v_note,
         decided_at  = now(),
         decided_by  = auth.uid(),
         booking_id  = v_booking,
         updated_at  = now()
   WHERE id = v_req.id;

  RETURN jsonb_build_object('ok', true, 'booking_id', v_booking, 'booking_number', v_number);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_booking_request(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_booking_request(uuid, numeric, text) TO authenticated;

COMMIT;
