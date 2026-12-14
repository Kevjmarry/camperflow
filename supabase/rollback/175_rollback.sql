-- Rollback for 175_discount_code_limit.sql: check_discount_code back to the 173 definition, table removed.
BEGIN;

DROP FUNCTION public.check_discount_code(uuid, text);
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

DROP TABLE IF EXISTS public.discount_code_failures;

COMMIT;
