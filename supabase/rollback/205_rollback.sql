-- Rollback 205: back to the 204 definition (checks every listed season on every change).

CREATE OR REPLACE FUNCTION public.discounts_check_seasons()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF cardinality(NEW.season_ids) > 0 AND EXISTS (
    SELECT 1 FROM unnest(NEW.season_ids) AS sid
     WHERE NOT EXISTS (SELECT 1 FROM public.rate_seasons s WHERE s.id = sid AND s.company_id = NEW.company_id)
  ) THEN
    RAISE EXCEPTION 'season_ids: every season must belong to the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.discounts_check_seasons() FROM PUBLIC, anon;
