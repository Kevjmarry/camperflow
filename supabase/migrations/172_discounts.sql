-- 172: company discounts, PR D1 (Kevin 2026-12-13).
-- Each company adds its own automatic discounts on Pricing → Discounts: long stay, early booking,
-- last minute, or a pickup-date promo, optionally for some vans only. A discount is a % (max 50,
-- one decimal) or a fixed amount, and lowers the RENTAL price only. When several fit, only the
-- biggest applies (the returning-guest discount of migration 125 included). Discounts in the widget
-- belong to the Online booking add-on.
--   1. discounts: one row per discount, company-scoped. Staff read, managers write (RLS).
--   2. booking_requests.discount_id / discount_name: which discount a request was sent with
--      (discount_percent / discount_amount from 125 hold its value).
--   3. get_widget_discounts(company): for the widget (anon). Active discounts plus the company's
--      date (demo clock aware), only when the widget shows prices and the add-on is on.
--   4. apply_request_discount(request, token, discount, amount): the widget API attaches the
--      winning discount to a just-sent request; the function checks every condition again.
-- No service-role key. Existing bookings and confirmed prices are not touched.

BEGIN;

-- ── 1. discounts ─────────────────────────────────────────────────────────────
CREATE TABLE public.discounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  kind            text NOT NULL CHECK (kind IN ('long_stay', 'early_booking', 'last_minute', 'dates')),
  value_type      text NOT NULL CHECK (value_type IN ('percent', 'amount')),
  value           numeric(10,2) NOT NULL CHECK (value > 0 AND value <= 100000),
  min_nights      smallint CHECK (min_nights IS NULL OR min_nights BETWEEN 1 AND 365),
  min_days_ahead  smallint CHECK (min_days_ahead IS NULL OR min_days_ahead BETWEEN 0 AND 730),
  max_days_ahead  smallint CHECK (max_days_ahead IS NULL OR max_days_ahead BETWEEN 0 AND 730),
  pickup_from     date,
  pickup_to       date,
  vehicle_ids     uuid[] CHECK (vehicle_ids IS NULL OR cardinality(vehicle_ids) <= 200),
  valid_from      date,
  valid_to        date,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discounts_percent_range CHECK (value_type <> 'percent' OR (value <= 50 AND value * 10 = trunc(value * 10))),
  CONSTRAINT discounts_pickup_range CHECK (pickup_from IS NULL OR pickup_to IS NULL OR pickup_to >= pickup_from),
  CONSTRAINT discounts_valid_range CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT discounts_days_range CHECK (min_days_ahead IS NULL OR max_days_ahead IS NULL OR max_days_ahead >= min_days_ahead)
);
CREATE INDEX discounts_company_idx ON public.discounts (company_id);

ALTER TABLE public.discounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY discounts_staff_select ON public.discounts
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY discounts_manager_insert ON public.discounts
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY discounts_manager_update ON public.discounts
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY discounts_manager_delete ON public.discounts
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.discounts TO authenticated;
REVOKE ALL ON public.discounts FROM anon;

-- ── 2. which discount a request was sent with ────────────────────────────────
ALTER TABLE public.booking_requests
  ADD COLUMN discount_id uuid REFERENCES public.discounts(id) ON DELETE SET NULL,
  ADD COLUMN discount_name text CHECK (discount_name IS NULL OR char_length(discount_name) <= 80);

-- ── 3. widget: active discounts + the company's date ─────────────────────────
CREATE FUNCTION public.get_widget_discounts(p_company_id uuid)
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
    'discounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'name', d.name, 'value_type', d.value_type, 'value', d.value,
               'min_nights', d.min_nights, 'min_days_ahead', d.min_days_ahead, 'max_days_ahead', d.max_days_ahead,
               'pickup_from', d.pickup_from, 'pickup_to', d.pickup_to, 'vehicle_ids', d.vehicle_ids,
               'valid_from', d.valid_from, 'valid_to', d.valid_to) ORDER BY d.created_at)
      FROM public.discounts d WHERE d.company_id = cs.id AND d.active), '[]'::jsonb))
  FROM cs
$$;
REVOKE ALL ON FUNCTION public.get_widget_discounts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_discounts(uuid) TO anon, authenticated;

-- ── 4. attach the winning discount to a just-sent request ────────────────────
CREATE FUNCTION public.apply_request_discount(p_request_id uuid, p_token uuid, p_discount_id uuid, p_amount numeric)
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
  IF NOT FOUND OR NOT public.company_has_addon(v_r.company_id, 'online_booking') THEN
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
  UPDATE public.booking_requests
     SET discount_id = v_d.id, discount_name = v_d.name,
         discount_percent = CASE WHEN v_d.value_type = 'percent' THEN v_d.value END,
         discount_amount = round(p_amount, 2) -- estimate (0 when the company shows no prices); staff set the final price
   WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_request_discount(uuid, uuid, uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_request_discount(uuid, uuid, uuid, numeric) TO anon, authenticated;

COMMIT;
