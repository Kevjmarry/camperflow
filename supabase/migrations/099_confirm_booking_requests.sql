-- Migration 099: staff answer booking requests (booking system, PR 6 of 7)
--
-- What it adds:
--   - booking_requests.final_price / staff_note: the price staff confirmed and the note or
--     decline reason sent to the guest.
--   - confirm_booking_request(id, price, note): SECURITY INVOKER, so RLS applies exactly as for
--     the logged-in staff user (admins / can_manage only, own company only). In ONE transaction:
--     checks the request is still pending and not expired and the dates are still free of
--     bookings, creates a confirmed booking at the company's default pick-up / return times
--     (company timezone), and marks the request confirmed with the booking linked. The
--     request row is locked first, so a double click cannot create two bookings.
--     The booking gets its checklists from the existing insert trigger (migration 077).
--     Request details go into bookings.staff_metadata.booking_request.
--     Returns { ok: true, booking_id, booking_number } or { ok: false, error }.
--   - pg_cron job "expire-booking-requests": every 15 minutes, pending requests past their
--     48-hour hold become 'expired'. (Holds already stop blocking dates at expiry; this keeps
--     the status right for the staff inbox.)
--
-- Rollback: supabase/rollback/099_rollback.sql

BEGIN;

ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS final_price numeric(10,2) CHECK (final_price IS NULL OR final_price >= 0),
  ADD COLUMN IF NOT EXISTS staff_note  text CHECK (staff_note IS NULL OR char_length(staff_note) <= 2000);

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

  INSERT INTO public.bookings (
    company_id, booking_number, status, pickup_at, return_at, vehicle_id,
    customer_name, customer_phone, customer_email, notes, staff_metadata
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
      'locale',          v_req.locale))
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

-- ── Expiry job (outside the transaction: pg_cron manages its own) ───────────
CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'expire-booking-requests';
SELECT cron.schedule(
  'expire-booking-requests',
  '*/15 * * * *',
  $$UPDATE public.booking_requests SET status = 'expired', updated_at = now() WHERE status = 'pending' AND expires_at <= now()$$
);
