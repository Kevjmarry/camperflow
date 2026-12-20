-- Rollback for migration 199: valid_cancellation_tiers back to its 193 definition (the live one
-- before 199). Rows with "amount" or "rental_only" saved meanwhile stay in the table (the check
-- is not re-run on existing rows) but can't be saved again: clear them first, e.g.
--   UPDATE public.company_settings SET cancellation_tiers = '[]'::jsonb
--    WHERE cancellation_tiers::text ~ '"amount"|"rental_only"';

BEGIN;

CREATE OR REPLACE FUNCTION public.valid_cancellation_tiers(p jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE e jsonb; seen int[] := '{}'; d numeric; v numeric;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 10 THEN RETURN false; END IF;
  FOR e IN SELECT * FROM jsonb_array_elements(p) LOOP
    IF jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'days') <> 'number' OR jsonb_typeof(e -> 'percent') <> 'number' THEN RETURN false; END IF;
    d := (e ->> 'days')::numeric; v := (e ->> 'percent')::numeric;
    IF d <> trunc(d) OR d < 0 OR d > 365 OR v <> trunc(v) OR v < 0 OR v > 100 OR d::int = ANY (seen) THEN RETURN false; END IF;
    seen := seen || d::int;
  END LOOP;
  RETURN true;
END;
$$;

COMMIT;
