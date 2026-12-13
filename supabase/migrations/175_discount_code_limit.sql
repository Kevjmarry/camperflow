-- 175: limit discount-code guessing (Kevin 2026-12-13).
-- check_discount_code (173) now notes every wrong code and refuses to check more codes:
--   • from one visitor: 10 wrong codes in 15 minutes for that company;
--   • for the whole company: 200 wrong codes in 15 minutes (guessers changing IP).
-- While blocked it returns {"error":"rate_limited"} (a valid code is not checked either).
-- The visitor is the IP Supabase receives (cf-connecting-ip, else the first x-forwarded-for),
-- stored only as an md5 hash; rows older than a day are removed as it runs.
-- The table has no grants (only this SECURITY DEFINER function writes it). No service-role key.

BEGIN;

CREATE TABLE public.discount_code_failures (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  uuid NOT NULL,
  visitor     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX discount_code_failures_company_idx ON public.discount_code_failures (company_id, created_at);
ALTER TABLE public.discount_code_failures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discount_code_failures FROM PUBLIC, anon, authenticated;

DROP FUNCTION public.check_discount_code(uuid, text);
CREATE FUNCTION public.check_discount_code(p_company_id uuid, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_headers jsonb;
  v_visitor text;
  v_result  jsonb;
BEGIN
  IF p_company_id IS NULL THEN RETURN NULL; END IF;
  BEGIN
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN v_headers := NULL;
  END;
  v_visitor := md5(coalesce(nullif(btrim(v_headers->>'cf-connecting-ip'), ''),
                            nullif(btrim(split_part(v_headers->>'x-forwarded-for', ',', 1)), ''),
                            'unknown'));

  IF (SELECT count(*) FROM public.discount_code_failures f
       WHERE f.company_id = p_company_id AND f.visitor = v_visitor AND f.created_at > now() - interval '15 minutes') >= 10
     OR (SELECT count(*) FROM public.discount_code_failures f
       WHERE f.company_id = p_company_id AND f.created_at > now() - interval '15 minutes') >= 200 THEN
    RETURN jsonb_build_object('error', 'rate_limited');
  END IF;

  SELECT jsonb_build_object(
           'id', d.id, 'name', d.name, 'value_type', d.value_type, 'value', d.value,
           'min_nights', d.min_nights, 'min_days_ahead', d.min_days_ahead, 'max_days_ahead', d.max_days_ahead,
           'pickup_from', d.pickup_from, 'pickup_to', d.pickup_to, 'vehicle_ids', d.vehicle_ids,
           'valid_from', d.valid_from, 'valid_to', d.valid_to)
    INTO v_result
    FROM public.discounts d
    JOIN public.company_settings cs ON cs.id = d.company_id
   WHERE d.company_id = p_company_id
     AND d.active
     AND d.code = upper(btrim(coalesce(p_code, '')))
     AND cs.widget_public_enabled AND cs.widget_show_prices
     AND public.company_has_addon(d.company_id, 'online_booking')
     AND (d.valid_from IS NULL OR d.valid_from <= (public.get_company_now(d.company_id) AT TIME ZONE public.company_tz(d.company_id))::date)
     AND (d.valid_to   IS NULL OR d.valid_to   >= (public.get_company_now(d.company_id) AT TIME ZONE public.company_tz(d.company_id))::date)
     AND (d.max_uses IS NULL OR public.discount_uses(d.id, NULL) < d.max_uses);

  IF v_result IS NULL THEN
    INSERT INTO public.discount_code_failures (company_id, visitor) VALUES (p_company_id, v_visitor);
    DELETE FROM public.discount_code_failures WHERE created_at < now() - interval '1 day';
  END IF;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.check_discount_code(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_discount_code(uuid, text) TO anon, authenticated;

COMMIT;
