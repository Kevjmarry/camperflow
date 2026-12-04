-- Migration 106: renter and driver details + online check-in (digital booking flow, Phase 2 PR A)
--
-- Record once: the guest fills in the details from home through their booking link (online
-- check-in), staff check and complete them at handover, and the contract (migration 107) is
-- filled from them.
--
-- 1. booking_renters: one row per booking. Individual (name, address, date of birth, ID number,
--    phone, email) or company (company name, IČO, DIČ, IČ DPH, represented by, address).
--    submitted_at = the guest sent it online; verified_at/by = staff checked it against the
--    documents at handover. After verification the guest can no longer change it.
-- 2. booking_drivers: up to 2 per booking (name, driving licence number).
-- 3. vehicles: max_weight_kg, seats, berths (for the contract; plate, make, model, year, VIN exist).
-- 4. Add-on 'digital_contracts' (seeded on for every existing company, like 101 did for
--    online_booking; switch off per company in company_addons). Online check-in needs it.
-- 5. Guest functions (anon, need booking number + secret guest token, like get_guest_booking):
--    - guest_get_checkin(code, token): saved details (or name/email/phone from the booking).
--    - guest_save_checkin(code, token, renter, drivers): saves; refused once staff verified it,
--      for cancelled bookings and after return.
--
-- Staff: everyone in the company reads and edits (handover is done by any staff); only
-- managers delete a renter record. Anonymous visitors have no table access.
-- Rollback: supabase/rollback/106_rollback.sql

BEGIN;

-- ── 1. booking_renters ───────────────────────────────────────────────────────
CREATE TABLE public.booking_renters (
  booking_id         uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
  company_id         uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  renter_type        text NOT NULL DEFAULT 'individual' CHECK (renter_type IN ('individual', 'company')),
  full_name          text CHECK (full_name IS NULL OR char_length(full_name) <= 200),
  street             text CHECK (street IS NULL OR char_length(street) <= 200),
  postal_code        text CHECK (postal_code IS NULL OR char_length(postal_code) <= 20),
  city               text CHECK (city IS NULL OR char_length(city) <= 100),
  country            text CHECK (country IS NULL OR char_length(country) <= 100),
  date_of_birth      date CHECK (date_of_birth IS NULL OR date_of_birth BETWEEN DATE '1900-01-01' AND current_date),
  id_document_number text CHECK (id_document_number IS NULL OR char_length(id_document_number) <= 50),
  phone              text CHECK (phone IS NULL OR char_length(phone) <= 50),
  email              text CHECK (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$')),
  company_name       text CHECK (company_name IS NULL OR char_length(company_name) <= 200),
  company_ico        text CHECK (company_ico IS NULL OR char_length(company_ico) <= 20),
  company_dic        text CHECK (company_dic IS NULL OR char_length(company_dic) <= 20),
  company_ic_dph     text CHECK (company_ic_dph IS NULL OR char_length(company_ic_dph) <= 20),
  represented_by     text CHECK (represented_by IS NULL OR char_length(represented_by) <= 200),
  submitted_at       timestamptz,
  verified_at        timestamptz,
  verified_by        uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_renters_company ON public.booking_renters (company_id);

ALTER TABLE public.booking_renters ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff read own company renters"
  ON public.booking_renters FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY "Staff add own company renters"
  ON public.booking_renters FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_id AND b.company_id = booking_renters.company_id)
  );

CREATE POLICY "Staff edit own company renters"
  ON public.booking_renters FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id())
  WITH CHECK (company_id = public.current_staff_company_id());

CREATE POLICY "Managers delete own company renters"
  ON public.booking_renters FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- ── 2. booking_drivers ───────────────────────────────────────────────────────
CREATE TABLE public.booking_drivers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id     uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  position       smallint NOT NULL CHECK (position IN (1, 2)),
  full_name      text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 200),
  licence_number text CHECK (licence_number IS NULL OR char_length(licence_number) <= 50),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id, position)
);
CREATE INDEX booking_drivers_company ON public.booking_drivers (company_id);

ALTER TABLE public.booking_drivers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff read own company drivers"
  ON public.booking_drivers FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY "Staff add own company drivers"
  ON public.booking_drivers FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_id AND b.company_id = booking_drivers.company_id)
  );

CREATE POLICY "Staff edit own company drivers"
  ON public.booking_drivers FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id())
  WITH CHECK (company_id = public.current_staff_company_id());

CREATE POLICY "Staff delete own company drivers"
  ON public.booking_drivers FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 3. Vehicle fields for the contract ───────────────────────────────────────
ALTER TABLE public.vehicles
  ADD COLUMN max_weight_kg integer  CHECK (max_weight_kg IS NULL OR max_weight_kg BETWEEN 1 AND 20000),
  ADD COLUMN seats         smallint CHECK (seats IS NULL OR seats BETWEEN 1 AND 20),
  ADD COLUMN berths        smallint CHECK (berths IS NULL OR berths BETWEEN 0 AND 20);

-- ── 4. Add-on ────────────────────────────────────────────────────────────────
INSERT INTO public.company_addons (company_id, addon_key, enabled, included_in_plan, activated_at)
SELECT id, 'digital_contracts', true, true, now()
FROM public.companies
ON CONFLICT (company_id, addon_key) DO NOTHING;

-- ── 5a. guest_get_checkin ────────────────────────────────────────────────────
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
                                            'licence_number', d.licence_number) ORDER BY d.position)
          FROM public.booking_drivers d WHERE d.booking_id = b.id), '[]'::jsonb)
  )
  FROM public.bookings b
  LEFT JOIN public.booking_renters r ON r.booking_id = b.id
  WHERE b.booking_number = p_code
    AND p_token IS NOT NULL
    AND b.guest_access_token = p_token
$$;
REVOKE ALL ON FUNCTION public.guest_get_checkin(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_get_checkin(text, uuid) TO anon, authenticated;

-- ── 5b. guest_save_checkin ───────────────────────────────────────────────────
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

  DELETE FROM public.booking_drivers WHERE booking_id = v_b.id;
  FOR v_driver IN SELECT * FROM jsonb_array_elements(p_drivers) LOOP
    v_pos := v_pos + 1;
    INSERT INTO public.booking_drivers (booking_id, company_id, position, full_name, licence_number)
    VALUES (v_b.id, v_b.company_id, v_pos, btrim(v_driver->>'full_name'),
            nullif(btrim(coalesce(v_driver->>'licence_number', '')), ''));
  END LOOP;

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_save_checkin(text, uuid, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_save_checkin(text, uuid, jsonb, jsonb) TO anon, authenticated;

COMMIT;
