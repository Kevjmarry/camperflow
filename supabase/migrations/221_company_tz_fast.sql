-- 221: company_tz() fast (Kevin 2026-12-25, Cowork speed re-check).
-- company_tz (122) checked the zone name against pg_timezone_names, which reads the whole time zone
-- database (~600 zones) on every call. The push job (run_push_notifications, every 15 min) calls it
-- many times per run: 5.5 s average, 16 s worst. Guest pages, widget pricing, vouchers and discounts
-- call it too. Same answer as before: the company's time zone, or 'UTC' when it is empty or not a
-- valid zone name; the check is now done by Postgres itself (AT TIME ZONE raises on a bad name).
-- Same signature, same SECURITY DEFINER + search_path, same grants (none: internal helper).

CREATE OR REPLACE FUNCTION public.company_tz(p_company uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v text;
BEGIN
  SELECT NULLIF(s.company_timezone, '') INTO v FROM public.company_settings s WHERE s.id = p_company;
  IF v IS NULL THEN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.company_settings s WHERE s.id = p_company) THEN 'UTC' ELSE NULL END;
  END IF;
  PERFORM now() AT TIME ZONE v; -- raises invalid_parameter_value for an unknown zone
  RETURN v;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN 'UTC';
END
$$;
REVOKE ALL ON FUNCTION public.company_tz(uuid) FROM PUBLIC, anon, authenticated;
