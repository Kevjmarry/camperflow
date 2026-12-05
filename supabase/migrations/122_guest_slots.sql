-- Migration 122: guest portal PR 4: pickup and return time slots
--
-- 1. booking_slots: the company's slots per weekday (ISO 1 = Monday … 7 = Sunday), separately for
--    pickup and return: start time and how many bookings fit. Staff of the company read; managers
--    add, change and remove. No active slots = guests don't see the feature.
-- 2. company_settings.slot_change_hours: until how many hours before pickup / return a guest can
--    still choose or change the time (default 24).
-- 3. bookings.pickup_slot_chosen_at / return_slot_chosen_at: when the guest chose the time (staff
--    see "chosen by the guest").
-- 4. get_guest_slots(code, token): main guest link only. The slots on the booking's pickup date and
--    return date (company time zone) with free places, the current times, whether each can still be
--    changed, the deadline and the company phone (for "please call us").
-- 5. guest_choose_slot(code, token, kind, time): main guest link only. Moves the booking's pickup or
--    return time to one of the company's slots on the same date. Refused after the deadline, for
--    cancelled bookings, a pickup once the camper is out, a full slot (checked under a lock so two
--    guests can't take the last place), or when the vehicle isn't free at that time. No request for
--    other times: guests call (decision 2026-12-04).
--
-- No service-role key. Rollback: supabase/rollback/122_rollback.sql

BEGIN;

-- ── 1. Slots ─────────────────────────────────────────────────────────────────
CREATE TABLE public.booking_slots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('pickup', 'return')),
  weekday     smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_time  time NOT NULL,
  capacity    smallint NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 50),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, kind, weekday, start_time)
);
CREATE INDEX booking_slots_company ON public.booking_slots (company_id, kind, weekday);

ALTER TABLE public.booking_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_slots FROM anon;
CREATE POLICY booking_slots_staff_select ON public.booking_slots
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
CREATE POLICY booking_slots_manager_insert ON public.booking_slots
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
CREATE POLICY booking_slots_manager_update ON public.booking_slots
  FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
CREATE POLICY booking_slots_manager_delete ON public.booking_slots
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- ── 2./3. Deadline and "chosen by the guest" ─────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN slot_change_hours smallint NOT NULL DEFAULT 24 CHECK (slot_change_hours BETWEEN 0 AND 336);
ALTER TABLE public.bookings
  ADD COLUMN pickup_slot_chosen_at timestamptz,
  ADD COLUMN return_slot_chosen_at timestamptz;

-- The company's time zone (falls back to UTC when it isn't a valid zone name).
CREATE FUNCTION public.company_tz(p_company uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = s.company_timezone) THEN s.company_timezone ELSE 'UTC' END
    FROM public.company_settings s WHERE s.id = p_company
$$;
REVOKE ALL ON FUNCTION public.company_tz(uuid) FROM PUBLIC, anon, authenticated;

-- ── 4. Slots for the guest ───────────────────────────────────────────────────
CREATE FUNCTION public.get_guest_slots(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b     record;
  v_tz    text;
  v_hours int;
  v_phone text;
  v_out   jsonb := '{}'::jsonb;
  v_kind  text;
  v_at    timestamptz;
  v_date  date;
  v_locked boolean;
BEGIN
  SELECT b.id, b.company_id, b.status::text AS status, b.pickup_at, b.return_at,
         b.pickup_slot_chosen_at, b.return_slot_chosen_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.booking_slots s WHERE s.company_id = v_b.company_id AND s.active)
     OR v_b.pickup_at IS NULL OR v_b.return_at IS NULL THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;
  v_tz := coalesce(public.company_tz(v_b.company_id), 'UTC');
  SELECT s.slot_change_hours, s.contact_phone INTO v_hours, v_phone FROM public.company_settings s WHERE s.id = v_b.company_id;
  v_hours := coalesce(v_hours, 24);

  FOREACH v_kind IN ARRAY ARRAY['pickup', 'return'] LOOP
    v_at := CASE WHEN v_kind = 'pickup' THEN v_b.pickup_at ELSE v_b.return_at END;
    v_date := (v_at AT TIME ZONE v_tz)::date;
    v_locked := v_b.status = 'cancelled' OR v_b.status = 'completed'
                OR (v_kind = 'pickup' AND v_b.status <> 'confirmed')
                OR now() > v_at - make_interval(hours => v_hours);
    v_out := v_out || jsonb_build_object(v_kind, jsonb_build_object(
      'date',       to_char(v_date, 'YYYY-MM-DD'),
      'time',       to_char((v_at AT TIME ZONE v_tz)::time, 'HH24:MI'),
      'locked',     v_locked,
      'chosen_at',  CASE WHEN v_kind = 'pickup' THEN v_b.pickup_slot_chosen_at ELSE v_b.return_slot_chosen_at END,
      'slots', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'time', to_char(s.start_time, 'HH24:MI'),
                 'capacity', s.capacity,
                 'free', greatest(0, s.capacity - (
                    SELECT count(*) FROM public.bookings o
                     WHERE o.company_id = v_b.company_id AND o.id <> v_b.id AND o.status::text <> 'cancelled'
                       AND ((CASE WHEN v_kind = 'pickup' THEN o.pickup_at ELSE o.return_at END) AT TIME ZONE v_tz)::date = v_date
                       AND ((CASE WHEN v_kind = 'pickup' THEN o.pickup_at ELSE o.return_at END) AT TIME ZONE v_tz)::time = s.start_time)),
                 'too_late', now() > ((v_date + s.start_time) AT TIME ZONE v_tz) - make_interval(hours => v_hours))
               ORDER BY s.start_time)
          FROM public.booking_slots s
         WHERE s.company_id = v_b.company_id AND s.kind = v_kind AND s.active
           AND s.weekday = extract(isodow FROM v_date)::int), '[]'::jsonb)));
  END LOOP;

  RETURN v_out || jsonb_build_object('enabled', true, 'deadline_hours', v_hours, 'phone', v_phone);
END;
$$;
REVOKE ALL ON FUNCTION public.get_guest_slots(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_slots(text, uuid) TO anon, authenticated;

-- ── 5. The guest chooses a slot ──────────────────────────────────────────────
CREATE FUNCTION public.guest_choose_slot(p_code text, p_token uuid, p_kind text, p_time text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b      record;
  v_tz     text;
  v_hours  int;
  v_at     timestamptz;
  v_date   date;
  v_time   time;
  v_cap    int;
  v_taken  int;
  v_new    timestamptz;
BEGIN
  IF coalesce(p_kind, '') NOT IN ('pickup', 'return') OR coalesce(p_time, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  v_time := p_time::time;

  SELECT b.id, b.company_id, b.vehicle_id, b.status::text AS status, b.pickup_at, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_b.pickup_at IS NULL OR v_b.return_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'locked');
  END IF;
  v_tz := coalesce(public.company_tz(v_b.company_id), 'UTC');
  SELECT coalesce(s.slot_change_hours, 24) INTO v_hours FROM public.company_settings s WHERE s.id = v_b.company_id;
  v_hours := coalesce(v_hours, 24);

  v_at := CASE WHEN p_kind = 'pickup' THEN v_b.pickup_at ELSE v_b.return_at END;
  v_date := (v_at AT TIME ZONE v_tz)::date;
  v_new := (v_date + v_time) AT TIME ZONE v_tz;
  IF v_b.status IN ('cancelled', 'completed') OR (p_kind = 'pickup' AND v_b.status <> 'confirmed')
     OR now() > v_at - make_interval(hours => v_hours) OR now() > v_new - make_interval(hours => v_hours) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'locked');
  END IF;

  SELECT s.capacity INTO v_cap FROM public.booking_slots s
   WHERE s.company_id = v_b.company_id AND s.kind = p_kind AND s.active
     AND s.weekday = extract(isodow FROM v_date)::int AND s.start_time = v_time;
  IF v_cap IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_slot');
  END IF;
  IF (p_kind = 'pickup' AND v_new >= v_b.return_at) OR (p_kind = 'return' AND v_new <= v_b.pickup_at) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- One guest at a time per company, type and date, so the last place can't be taken twice.
  PERFORM pg_advisory_xact_lock(hashtext('booking_slots:' || v_b.company_id::text || ':' || p_kind || ':' || v_date::text));
  SELECT count(*) INTO v_taken FROM public.bookings o
   WHERE o.company_id = v_b.company_id AND o.id <> v_b.id AND o.status::text <> 'cancelled'
     AND ((CASE WHEN p_kind = 'pickup' THEN o.pickup_at ELSE o.return_at END) AT TIME ZONE v_tz)::date = v_date
     AND ((CASE WHEN p_kind = 'pickup' THEN o.pickup_at ELSE o.return_at END) AT TIME ZONE v_tz)::time = v_time;
  IF v_taken >= v_cap THEN
    RETURN jsonb_build_object('ok', false, 'error', 'full');
  END IF;

  -- The vehicle must be free over the new pickup → return time (another booking's handover).
  IF v_b.vehicle_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.bookings o
     WHERE o.company_id = v_b.company_id AND o.vehicle_id = v_b.vehicle_id AND o.id <> v_b.id
       AND o.status::text <> 'cancelled'
       AND o.pickup_at < CASE WHEN p_kind = 'return' THEN v_new ELSE v_b.return_at END
       AND o.return_at > CASE WHEN p_kind = 'pickup' THEN v_new ELSE v_b.pickup_at END) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'conflict');
  END IF;

  BEGIN
    IF p_kind = 'pickup' THEN
      UPDATE public.bookings SET pickup_at = v_new, pickup_slot_chosen_at = now() WHERE id = v_b.id;
    ELSE
      UPDATE public.bookings SET return_at = v_new, return_slot_chosen_at = now() WHERE id = v_b.id;
    END IF;
  EXCEPTION WHEN exclusion_violation OR check_violation THEN
    -- The vehicle isn't free at that time (another booking): guests call instead.
    RETURN jsonb_build_object('ok', false, 'error', 'conflict');
  END;
  RETURN jsonb_build_object('ok', true, 'at', v_new);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_choose_slot(text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_choose_slot(text, uuid, text, text) TO anon, authenticated;

COMMIT;
