-- 205: deleting several seasons at once failed when a discount code listed them (found 2026-12-22:
-- the Alpine demo reset failed with "season_ids: every season must belong to the same company").
--
-- Why: rate_seasons_forget_in_discounts (204) runs after each deleted season and removes it from
-- discounts.season_ids. When one statement deletes seasons A and B, the row trigger for A sees B
-- already gone, but B is still listed on the discount, and discounts_check_seasons refused the update.
--
-- Fix: the same-company check only looks at seasons being ADDED (not in OLD.season_ids). Seasons
-- already on the discount were checked when they were added; removing ids never needs the check.
-- Inserts and a changed company_id still check every listed season, as before.

CREATE OR REPLACE FUNCTION public.discounts_check_seasons()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF cardinality(NEW.season_ids) > 0 AND EXISTS (
    SELECT 1 FROM unnest(NEW.season_ids) AS sid
     WHERE (TG_OP = 'INSERT' OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NOT (sid = ANY (OLD.season_ids)))
       AND NOT EXISTS (SELECT 1 FROM public.rate_seasons s WHERE s.id = sid AND s.company_id = NEW.company_id)
  ) THEN
    RAISE EXCEPTION 'season_ids: every season must belong to the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.discounts_check_seasons() FROM PUBLIC, anon;
