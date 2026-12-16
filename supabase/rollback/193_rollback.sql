-- Rollback for 193 (loyalty tiers, discounts that add up, cancellation scale).
-- Puts the patched functions back as they were (live definitions after 192) and removes the new
-- columns and functions. Requests that got several discounts keep their saved total and names.

BEGIN;

DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.get_guest_rebook(text, uuid)', 1,
       '''percent'',\s*public\.rebook_percent\(v_b\.id\),',
       '''percent'', v_s.percent,'),
      ('public.get_rebook_offer(uuid, uuid)', 1,
       'jsonb_build_object\(''percent'',\s*public\.rebook_percent\(v_b\.id\),',
       'jsonb_build_object(''percent'', v_s.percent,'),
      ('public.apply_rebook_discount(uuid, uuid, uuid, numeric)', 1,
       'discount_percent\s*=\s*public\.rebook_percent\(v_b\.id\),',
       'discount_percent = v_s.percent,'),
      ('public.apply_rebook_discount(uuid, uuid, uuid, numeric)', 2,
       '''ok'',\s*true,\s*''percent'',\s*public\.rebook_percent\(v_b\.id\)\)',
       '''ok'', true, ''percent'', v_s.percent)'),
      ('public.get_widget_discounts(uuid)', 1,
       '''stack'',\s*\(SELECT jsonb_build_object\(''mode'', x\.discount_stack_mode, ''max_percent'', x\.discount_stack_max_percent\) FROM public\.company_settings x WHERE x\.id = cs\.id\),\s*',
       ''),
      ('public.get_guest_trip_info(text, uuid)', 1,
       '''cancellation'',\s*coalesce\(s\.cancellation_tiers,\s*''\[\]''::jsonb\),\s*',
       '')
    ) AS t(fn, step, pat, rep)
    ORDER BY fn, step
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    SELECT count(*) INTO n FROM regexp_matches(def, item.pat, 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION '% (step %): expected exactly one match, found %', item.fn, item.step, n;
    END IF;
    EXECUTE regexp_replace(def, item.pat, item.rep);
  END LOOP;
END
$$;

-- pricing_company_rules as in 192.
CREATE OR REPLACE FUNCTION public.pricing_company_rules(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object('km_per_day', s.mileage_km_per_day, 'extra_km_price', s.mileage_extra_km_price,
                            'timezone', s.company_timezone)
    FROM public.company_settings s WHERE s.id = p_company_id
$$;
REVOKE ALL ON FUNCTION public.pricing_company_rules(uuid) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.apply_request_discounts(uuid, uuid, uuid[], numeric, text);
DROP FUNCTION IF EXISTS public.rebook_percent(uuid);

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS rebook_discount_tiers,
  DROP COLUMN IF EXISTS discount_stack_mode,
  DROP COLUMN IF EXISTS discount_stack_max_percent,
  DROP COLUMN IF EXISTS cancellation_tiers;

DROP FUNCTION IF EXISTS public.valid_rebook_tiers(jsonb);
DROP FUNCTION IF EXISTS public.valid_cancellation_tiers(jsonb);

COMMIT;
