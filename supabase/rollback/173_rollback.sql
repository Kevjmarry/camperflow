-- Rollback for 173_discount_codes.sql: back to the 172 definitions.
-- Code discounts are deleted (the 172 kind check has no 'code'); requests keep their stored
-- discount_name / amounts, their discount_id becomes NULL.

BEGIN;

DROP FUNCTION IF EXISTS public.check_discount_code(uuid, text);

-- 4-argument version back to the 172 body (before dropping the 5-argument one it calls).
CREATE OR REPLACE FUNCTION public.apply_request_discount(p_request_id uuid, p_token uuid, p_discount_id uuid, p_amount numeric)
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

DROP FUNCTION IF EXISTS public.apply_request_discount(uuid, uuid, uuid, numeric, text);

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
    'discounts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'name', d.name, 'value_type', d.value_type, 'value', d.value,
               'min_nights', d.min_nights, 'min_days_ahead', d.min_days_ahead, 'max_days_ahead', d.max_days_ahead,
               'pickup_from', d.pickup_from, 'pickup_to', d.pickup_to, 'vehicle_ids', d.vehicle_ids,
               'valid_from', d.valid_from, 'valid_to', d.valid_to) ORDER BY d.created_at)
      FROM public.discounts d WHERE d.company_id = cs.id AND d.active), '[]'::jsonb))
  FROM cs
$$;

DROP FUNCTION IF EXISTS public.discount_uses(uuid, uuid);

DELETE FROM public.discounts WHERE kind = 'code';
DROP INDEX IF EXISTS public.discounts_company_code_key;
ALTER TABLE public.discounts
  DROP CONSTRAINT IF EXISTS discounts_code_kind,
  DROP COLUMN IF EXISTS code,
  DROP COLUMN IF EXISTS max_uses,
  DROP CONSTRAINT IF EXISTS discounts_kind_check;
ALTER TABLE public.discounts
  ADD CONSTRAINT discounts_kind_check CHECK (kind IN ('long_stay', 'early_booking', 'last_minute', 'dates'));

COMMIT;
