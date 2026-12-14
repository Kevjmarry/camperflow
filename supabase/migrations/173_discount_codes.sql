-- 173: discount codes, PR D2 (Kevin 2026-12-13).
-- A company can make a discount that only applies with a code the guest types in the booking widget
-- (kind 'code'), optionally limited to a number of uses, some vans, a minimum stay, pickup dates and
-- offer dates. Codes are never listed publicly: the widget checks one code at a time. The biggest
-- discount that fits still wins (a code does not stack with automatic or returning-guest discounts).
-- A use counts while its request is pending (not expired) or confirmed, so a limit can't be overrun.
--   1. discounts: kind 'code', code (A–Z, 0–9, - _; 3–30, stored upper-case, unique per company), max_uses.
--   2. get_widget_discounts: leaves code discounts out; says whether the company has any (has_codes).
--   3. check_discount_code(company, code): for the widget (anon). The discount when the code is valid.
--   4. apply_request_discount(..., p_code): a code discount only with its code, and within max_uses.
--      The 4-argument version (172) stays for callers without a code.
-- No service-role key.

BEGIN;

-- ── 1. code discounts ────────────────────────────────────────────────────────
ALTER TABLE public.discounts DROP CONSTRAINT IF EXISTS discounts_kind_check;
ALTER TABLE public.discounts
  ADD CONSTRAINT discounts_kind_check CHECK (kind IN ('long_stay', 'early_booking', 'last_minute', 'dates', 'code'));
ALTER TABLE public.discounts
  ADD COLUMN code text CHECK (code IS NULL OR code ~ '^[A-Z0-9_-]{3,30}$'),
  ADD COLUMN max_uses integer CHECK (max_uses IS NULL OR max_uses BETWEEN 1 AND 100000),
  ADD CONSTRAINT discounts_code_kind CHECK ((kind = 'code') = (code IS NOT NULL));
CREATE UNIQUE INDEX discounts_company_code_key ON public.discounts (company_id, code) WHERE code IS NOT NULL;

-- Uses of a discount: requests that carry it and are pending (not expired) or confirmed.
CREATE FUNCTION public.discount_uses(p_discount uuid, p_except uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::int FROM public.booking_requests r
   WHERE r.discount_id = p_discount AND r.id IS DISTINCT FROM p_except
     AND (r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now()))
$$;
REVOKE ALL ON FUNCTION public.discount_uses(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── 2. widget list: no code discounts; has_codes ─────────────────────────────
CREATE OR REPLACE FUNCTION public.get_widget_discounts(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cs AS (
    SELECT id FROM public.company_settings
    WHERE  id = p_company_id
      AND  widget_public_enabled = true
      AND  widget_show_prices = true
      AND  public.company_has_addon(id, 'online_booking')
  )
  SELECT jsonb_build_object(
    'today', (public.get_company_now(cs.id) AT TIME ZONE public.company_tz(cs.id))::date,
    'has_codes', EXISTS (SELECT 1 FROM public.discounts d WHERE d.company_id = cs.id AND d.active AND d.code IS NOT NULL),
    'discounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'name', d.name, 'value_type', d.value_type, 'value', d.value,
               'min_nights', d.min_nights, 'min_days_ahead', d.min_days_ahead, 'max_days_ahead', d.max_days_ahead,
               'pickup_from', d.pickup_from, 'pickup_to', d.pickup_to, 'vehicle_ids', d.vehicle_ids,
               'valid_from', d.valid_from, 'valid_to', d.valid_to) ORDER BY d.created_at)
      FROM public.discounts d WHERE d.company_id = cs.id AND d.active AND d.code IS NULL), '[]'::jsonb))
  FROM cs
$$;

-- ── 3. check one code ────────────────────────────────────────────────────────
CREATE FUNCTION public.check_discount_code(p_company_id uuid, p_code text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
           'id', d.id, 'name', d.name, 'value_type', d.value_type, 'value', d.value,
           'min_nights', d.min_nights, 'min_days_ahead', d.min_days_ahead, 'max_days_ahead', d.max_days_ahead,
           'pickup_from', d.pickup_from, 'pickup_to', d.pickup_to, 'vehicle_ids', d.vehicle_ids,
           'valid_from', d.valid_from, 'valid_to', d.valid_to)
    FROM public.discounts d
    JOIN public.company_settings cs ON cs.id = d.company_id
   WHERE d.company_id = p_company_id
     AND d.active
     AND d.code = upper(btrim(coalesce(p_code, '')))
     AND cs.widget_public_enabled AND cs.widget_show_prices
     AND public.company_has_addon(d.company_id, 'online_booking')
     AND (d.valid_from IS NULL OR d.valid_from <= (public.get_company_now(d.company_id) AT TIME ZONE public.company_tz(d.company_id))::date)
     AND (d.valid_to   IS NULL OR d.valid_to   >= (public.get_company_now(d.company_id) AT TIME ZONE public.company_tz(d.company_id))::date)
     AND (d.max_uses IS NULL OR public.discount_uses(d.id, NULL) < d.max_uses)
$$;
REVOKE ALL ON FUNCTION public.check_discount_code(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_discount_code(uuid, text) TO anon, authenticated;

-- ── 4. attach a discount (with its code when it has one) ─────────────────────
CREATE FUNCTION public.apply_request_discount(p_request_id uuid, p_token uuid, p_discount_id uuid, p_amount numeric, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r     record;
  v_d     record;
  v_today date;
  v_ahead int;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_discount_id IS NULL
     OR p_amount IS NULL OR p_amount < 0 OR p_amount > 100000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.vehicle_id, r.pickup_date, r.return_date,
         r.rebook_booking_id, r.discount_id INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token
   FOR UPDATE;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.rebook_booking_id IS NOT NULL OR v_r.discount_id IS NOT NULL
     OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT d.* INTO v_d FROM public.discounts d
   WHERE d.id = p_discount_id AND d.company_id = v_r.company_id AND d.active;
  IF NOT FOUND OR NOT public.company_has_addon(v_r.company_id, 'online_booking')
     OR (v_d.code IS NOT NULL AND v_d.code IS DISTINCT FROM upper(btrim(coalesce(p_code, '')))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  v_today := (public.get_company_now(v_r.company_id) AT TIME ZONE public.company_tz(v_r.company_id))::date;
  v_ahead := v_r.pickup_date - v_today;
  IF (v_d.valid_from IS NOT NULL AND v_today < v_d.valid_from)
     OR (v_d.valid_to IS NOT NULL AND v_today > v_d.valid_to)
     OR (v_d.min_nights IS NOT NULL AND (v_r.return_date - v_r.pickup_date) < v_d.min_nights)
     OR (v_d.min_days_ahead IS NOT NULL AND v_ahead < v_d.min_days_ahead)
     OR (v_d.max_days_ahead IS NOT NULL AND v_ahead > v_d.max_days_ahead)
     OR (v_d.pickup_from IS NOT NULL AND v_r.pickup_date < v_d.pickup_from)
     OR (v_d.pickup_to IS NOT NULL AND v_r.pickup_date > v_d.pickup_to)
     OR (v_d.vehicle_ids IS NOT NULL AND cardinality(v_d.vehicle_ids) > 0 AND NOT (v_r.vehicle_id = ANY (v_d.vehicle_ids))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  IF v_d.max_uses IS NOT NULL THEN
    -- One request at a time per discount, so the limit can't be overrun.
    PERFORM pg_advisory_xact_lock(hashtext('discount:' || v_d.id::text));
    IF public.discount_uses(v_d.id, v_r.id) >= v_d.max_uses THEN
      RETURN jsonb_build_object('ok', false, 'error', 'used_up');
    END IF;
  END IF;
  UPDATE public.booking_requests
     SET discount_id = v_d.id, discount_name = v_d.name,
         discount_percent = CASE WHEN v_d.value_type = 'percent' THEN v_d.value END,
         discount_amount = round(p_amount, 2)
   WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_request_discount(uuid, uuid, uuid, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_request_discount(uuid, uuid, uuid, numeric, text) TO anon, authenticated;

-- The 4-argument version (172): same rules, no code (so a code discount is refused).
CREATE OR REPLACE FUNCTION public.apply_request_discount(p_request_id uuid, p_token uuid, p_discount_id uuid, p_amount numeric)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.apply_request_discount(p_request_id, p_token, p_discount_id, p_amount, NULL::text)
$$;

COMMIT;
