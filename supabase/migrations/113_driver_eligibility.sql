-- Migration 113: driver eligibility (age and licence rules per company)
--
-- What it adds:
-- 1. company_settings: the company's own limits (driver_min_age, driver_max_age,
--    driver_min_licence_years) and its insurer's (insurer_min_age, insurer_max_age,
--    insurer_min_licence_years). All optional (NULL = no limit). The stricter of the two applies.
-- 2. booking_drivers: date_of_birth and licence_issued_on (checked against the limits on the
--    pickup date), and a manager's override of a failed check: override_reason, override_by,
--    override_at.
-- 3. Trigger booking_drivers_override_guard:
--    - an override can only be set or changed by a manager of the driver's company, with a reason
--      of at least 5 characters; who and when are stamped by the database, never by the caller;
--    - changing the driver's name, date of birth or licence date clears the override.
-- 4. guest_get_checkin / guest_save_checkin (live 106 definitions) with the new driver fields:
--    - get returns each driver's date of birth and licence date, the pickup time and the limits
--      that apply (effective values only, not the company's and insurer's separately);
--    - save validates the dates and updates drivers in place by position (so a manager's
--      override survives a re-save with the same details; extra positions are removed).
--    Guest access stays booking number + secret token. No new anon table access.
--
-- Staff access to booking_drivers is unchanged (106 policies); company_settings columns follow
-- the existing staff policies (anon has no access to the new columns).
-- Rollback: supabase/rollback/113_rollback.sql

BEGIN;

-- ── 1. Company limits ────────────────────────────────────────────────────────

ALTER TABLE public.company_settings
  ADD COLUMN driver_min_age            smallint CHECK (driver_min_age IS NULL OR driver_min_age BETWEEN 16 AND 99),
  ADD COLUMN driver_max_age            smallint CHECK (driver_max_age IS NULL OR driver_max_age BETWEEN 16 AND 120),
  ADD COLUMN driver_min_licence_years  smallint CHECK (driver_min_licence_years IS NULL OR driver_min_licence_years BETWEEN 0 AND 80),
  ADD COLUMN insurer_min_age           smallint CHECK (insurer_min_age IS NULL OR insurer_min_age BETWEEN 16 AND 99),
  ADD COLUMN insurer_max_age           smallint CHECK (insurer_max_age IS NULL OR insurer_max_age BETWEEN 16 AND 120),
  ADD COLUMN insurer_min_licence_years smallint CHECK (insurer_min_licence_years IS NULL OR insurer_min_licence_years BETWEEN 0 AND 80),
  ADD CONSTRAINT company_settings_driver_age_range  CHECK (driver_min_age IS NULL OR driver_max_age IS NULL OR driver_min_age <= driver_max_age),
  ADD CONSTRAINT company_settings_insurer_age_range CHECK (insurer_min_age IS NULL OR insurer_max_age IS NULL OR insurer_min_age <= insurer_max_age);

-- ── 2. Driver facts and override ─────────────────────────────────────────────

ALTER TABLE public.booking_drivers
  ADD COLUMN date_of_birth     date CHECK (date_of_birth IS NULL OR date_of_birth BETWEEN DATE '1900-01-01' AND current_date),
  ADD COLUMN licence_issued_on date CHECK (licence_issued_on IS NULL OR licence_issued_on BETWEEN DATE '1900-01-01' AND current_date),
  ADD COLUMN override_reason   text CHECK (override_reason IS NULL OR char_length(override_reason) BETWEEN 5 AND 500),
  ADD COLUMN override_by       uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  ADD COLUMN override_at       timestamptz;

-- ── 3. Override guard ────────────────────────────────────────────────────────

CREATE FUNCTION public.booking_drivers_override_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- New details: an earlier override no longer applies.
  IF TG_OP = 'UPDATE'
     AND (NEW.full_name IS DISTINCT FROM OLD.full_name
          OR NEW.date_of_birth IS DISTINCT FROM OLD.date_of_birth
          OR NEW.licence_issued_on IS DISTINCT FROM OLD.licence_issued_on)
     AND NEW.override_reason IS NOT DISTINCT FROM OLD.override_reason THEN
    NEW.override_reason := NULL;
  END IF;

  NEW.override_reason := nullif(btrim(coalesce(NEW.override_reason, '')), '');

  IF NEW.override_reason IS NULL THEN
    NEW.override_by := NULL;
    NEW.override_at := NULL;
  ELSIF TG_OP = 'INSERT' OR NEW.override_reason IS DISTINCT FROM OLD.override_reason THEN
    IF NOT public.current_staff_can_manage()
       OR NEW.company_id IS DISTINCT FROM public.current_staff_company_id() THEN
      RAISE EXCEPTION 'Only a manager can override driver requirements' USING ERRCODE = '42501';
    END IF;
    IF char_length(NEW.override_reason) < 5 THEN
      RAISE EXCEPTION 'An override needs a reason of at least 5 characters' USING ERRCODE = '23514';
    END IF;
    NEW.override_by := (SELECT sp.profile_id FROM public.staff_profiles sp
                         WHERE sp.auth_user_id = auth.uid() AND sp.company_id = NEW.company_id
                         LIMIT 1);
    NEW.override_at := now();
  ELSE
    -- Same reason as before: keep who and when.
    NEW.override_by := OLD.override_by;
    NEW.override_at := OLD.override_at;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_drivers_override_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER booking_drivers_override_guard
  BEFORE INSERT OR UPDATE ON public.booking_drivers
  FOR EACH ROW EXECUTE FUNCTION public.booking_drivers_override_guard();

-- ── 4a. guest_get_checkin (106 + driver dates, pickup, limits) ───────────────

CREATE OR REPLACE FUNCTION public.guest_get_checkin(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'enabled', public.company_has_addon(b.company_id, 'digital_contracts'),
    'locked', coalesce(r.verified_at IS NOT NULL, false)
              OR b.status::text = 'cancelled' OR b.return_at < now(),
    'submitted_at', r.submitted_at,
    'pickup_at', b.pickup_at,
    'timezone', cs.company_timezone,
    'driver_rules', jsonb_build_object(
      'min_age', greatest(cs.driver_min_age, cs.insurer_min_age),
      'max_age', least(cs.driver_max_age, cs.insurer_max_age),
      'min_licence_years', greatest(cs.driver_min_licence_years, cs.insurer_min_licence_years)),
    'renter', CASE WHEN r.booking_id IS NULL THEN
        jsonb_build_object('renter_type', 'individual', 'full_name', b.customer_name,
                           'email', b.customer_email, 'phone', b.customer_phone)
      ELSE jsonb_build_object(
        'renter_type', r.renter_type, 'full_name', r.full_name, 'street', r.street,
        'postal_code', r.postal_code, 'city', r.city, 'country', r.country,
        'date_of_birth', r.date_of_birth, 'id_document_number', r.id_document_number,
        'phone', r.phone, 'email', r.email, 'company_name', r.company_name,
        'company_ico', r.company_ico, 'company_dic', r.company_dic,
        'company_ic_dph', r.company_ic_dph, 'represented_by', r.represented_by)
      END,
    'drivers', coalesce((
        SELECT jsonb_agg(jsonb_build_object('position', d.position, 'full_name', d.full_name,
                                            'licence_number', d.licence_number,
                                            'date_of_birth', d.date_of_birth,
                                            'licence_issued_on', d.licence_issued_on) ORDER BY d.position)
          FROM public.booking_drivers d WHERE d.booking_id = b.id), '[]'::jsonb)
  )
  FROM public.bookings b
  LEFT JOIN public.booking_renters r ON r.booking_id = b.id
  LEFT JOIN public.company_settings cs ON cs.id = b.company_id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.guest_get_checkin(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_get_checkin(text, uuid) TO anon, authenticated;

-- ── 4b. guest_save_checkin (106 + driver dates, update in place) ─────────────

CREATE OR REPLACE FUNCTION public.guest_save_checkin(p_code text, p_token uuid, p_renter jsonb, p_drivers jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b       record;
  v_type    text;
  v_dob     date;
  v_ddob    date;
  v_dlic    date;
  v_driver  jsonb;
  v_pos     smallint := 0;
  v_txt     text;
  -- renter text fields and their maximum lengths (same as the table checks)
  v_fields  text[] := ARRAY['full_name','street','postal_code','city','country','id_document_number',
                            'phone','email','company_name','company_ico','company_dic','company_ic_dph','represented_by'];
  v_limits  int[]  := ARRAY[200,200,20,100,100,50,50,254,200,20,20,20,200];
  i         int;
BEGIN
  SELECT b.id, b.company_id, b.status::text AS status, b.return_at INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT public.company_has_addon(v_b.company_id, 'digital_contracts') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  IF v_b.status = 'cancelled' OR v_b.return_at < now()
     OR EXISTS (SELECT 1 FROM public.booking_renters r WHERE r.booking_id = v_b.id AND r.verified_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'locked');
  END IF;

  -- Input
  IF p_renter IS NULL OR jsonb_typeof(p_renter) <> 'object' OR char_length(p_renter::text) > 5000
     OR p_drivers IS NULL OR jsonb_typeof(p_drivers) <> 'array' OR jsonb_array_length(p_drivers) > 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  v_type := coalesce(p_renter->>'renter_type', 'individual');
  IF v_type NOT IN ('individual', 'company') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  FOR i IN 1 .. array_length(v_fields, 1) LOOP
    v_txt := btrim(coalesce(p_renter->>v_fields[i], ''));
    IF char_length(v_txt) > v_limits[i] THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', v_fields[i]);
    END IF;
  END LOOP;
  IF nullif(btrim(coalesce(p_renter->>'email', '')), '') IS NOT NULL
     AND btrim(p_renter->>'email') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', 'email');
  END IF;
  IF nullif(p_renter->>'date_of_birth', '') IS NOT NULL THEN
    BEGIN
      v_dob := (p_renter->>'date_of_birth')::date;
    EXCEPTION WHEN others THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', 'date_of_birth');
    END;
    IF v_dob < DATE '1900-01-01' OR v_dob > current_date - interval '18 years' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', 'date_of_birth');
    END IF;
  END IF;
  IF (v_type = 'individual' AND nullif(btrim(coalesce(p_renter->>'full_name', '')), '') IS NULL)
     OR (v_type = 'company' AND nullif(btrim(coalesce(p_renter->>'company_name', '')), '') IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', CASE WHEN v_type = 'company' THEN 'company_name' ELSE 'full_name' END);
  END IF;
  FOR v_driver IN SELECT * FROM jsonb_array_elements(p_drivers) LOOP
    IF jsonb_typeof(v_driver) <> 'object'
       OR char_length(btrim(coalesce(v_driver->>'full_name', ''))) NOT BETWEEN 1 AND 200
       OR char_length(btrim(coalesce(v_driver->>'licence_number', ''))) > 50 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', 'drivers');
    END IF;
    -- Driver dates (113): optional; birth 1900 … 16 years ago, licence after birth and not in the future.
    v_ddob := NULL; v_dlic := NULL;
    BEGIN
      v_ddob := nullif(btrim(coalesce(v_driver->>'date_of_birth', '')), '')::date;
      v_dlic := nullif(btrim(coalesce(v_driver->>'licence_issued_on', '')), '')::date;
    EXCEPTION WHEN others THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', 'driver_dates');
    END;
    IF (v_ddob IS NOT NULL AND (v_ddob < DATE '1900-01-01' OR v_ddob > current_date - interval '16 years'))
       OR (v_dlic IS NOT NULL AND (v_dlic < DATE '1900-01-01' OR v_dlic > current_date))
       OR (v_ddob IS NOT NULL AND v_dlic IS NOT NULL AND v_dlic < v_ddob) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input', 'field', 'driver_dates');
    END IF;
  END LOOP;

  -- Save
  INSERT INTO public.booking_renters AS r (
    booking_id, company_id, renter_type, full_name, street, postal_code, city, country,
    date_of_birth, id_document_number, phone, email, company_name, company_ico, company_dic,
    company_ic_dph, represented_by, submitted_at, updated_at
  ) VALUES (
    v_b.id, v_b.company_id, v_type,
    nullif(btrim(coalesce(p_renter->>'full_name', '')), ''),
    nullif(btrim(coalesce(p_renter->>'street', '')), ''),
    nullif(btrim(coalesce(p_renter->>'postal_code', '')), ''),
    nullif(btrim(coalesce(p_renter->>'city', '')), ''),
    nullif(btrim(coalesce(p_renter->>'country', '')), ''),
    v_dob,
    nullif(btrim(coalesce(p_renter->>'id_document_number', '')), ''),
    nullif(btrim(coalesce(p_renter->>'phone', '')), ''),
    lower(nullif(btrim(coalesce(p_renter->>'email', '')), '')),
    nullif(btrim(coalesce(p_renter->>'company_name', '')), ''),
    nullif(btrim(coalesce(p_renter->>'company_ico', '')), ''),
    nullif(btrim(coalesce(p_renter->>'company_dic', '')), ''),
    nullif(btrim(coalesce(p_renter->>'company_ic_dph', '')), ''),
    nullif(btrim(coalesce(p_renter->>'represented_by', '')), ''),
    now(), now()
  )
  ON CONFLICT (booking_id) DO UPDATE SET
    renter_type = EXCLUDED.renter_type, full_name = EXCLUDED.full_name, street = EXCLUDED.street,
    postal_code = EXCLUDED.postal_code, city = EXCLUDED.city, country = EXCLUDED.country,
    date_of_birth = EXCLUDED.date_of_birth, id_document_number = EXCLUDED.id_document_number,
    phone = EXCLUDED.phone, email = EXCLUDED.email, company_name = EXCLUDED.company_name,
    company_ico = EXCLUDED.company_ico, company_dic = EXCLUDED.company_dic,
    company_ic_dph = EXCLUDED.company_ic_dph, represented_by = EXCLUDED.represented_by,
    submitted_at = now(), updated_at = now()
  WHERE r.verified_at IS NULL;

  -- Drivers by position (113): update in place, so an override survives an unchanged re-save
  -- (the override guard clears it when the name or dates change).
  FOR v_driver IN SELECT * FROM jsonb_array_elements(p_drivers) LOOP
    v_pos := v_pos + 1;
    INSERT INTO public.booking_drivers AS d (booking_id, company_id, position, full_name, licence_number,
                                             date_of_birth, licence_issued_on)
    VALUES (v_b.id, v_b.company_id, v_pos, btrim(v_driver->>'full_name'),
            nullif(btrim(coalesce(v_driver->>'licence_number', '')), ''),
            nullif(btrim(coalesce(v_driver->>'date_of_birth', '')), '')::date,
            nullif(btrim(coalesce(v_driver->>'licence_issued_on', '')), '')::date)
    ON CONFLICT (booking_id, position) DO UPDATE SET
      full_name = EXCLUDED.full_name, licence_number = EXCLUDED.licence_number,
      date_of_birth = EXCLUDED.date_of_birth, licence_issued_on = EXCLUDED.licence_issued_on,
      updated_at = now();
  END LOOP;
  DELETE FROM public.booking_drivers WHERE booking_id = v_b.id AND position > v_pos;

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_save_checkin(text, uuid, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_save_checkin(text, uuid, jsonb, jsonb) TO anon, authenticated;

COMMIT;
