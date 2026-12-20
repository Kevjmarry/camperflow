-- 199: Cancellation scale rows can keep a fixed amount (Epic audit 2026-12-20: "more than 30 days
-- before pickup = €50"), and a % row can leave fees and packages out of the %.
--
-- company_settings.cancellation_tiers rows, each one of:
--   { days, percent [, rental_only] }  cancelled `days`+ days before pickup → percent of the price
--                                      (rental_only = true: of the price without fees and packages)
--   { days, amount }                   cancelled `days`+ days before pickup → a fixed amount
-- Only the check changes: the scale still reaches the widget, the guest trip page and contracts as
-- before (pricing_company_rules, get_guest_trip_info, staff contract route), which pass it on as is.
-- Existing { days, percent } rows stay valid.
--
-- Rollback: supabase/rollback/199_rollback.sql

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
    IF jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'days') <> 'number' THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(e) k WHERE k NOT IN ('days', 'percent', 'amount', 'rental_only')) THEN RETURN false; END IF;
    IF (e ? 'percent') = (e ? 'amount') THEN RETURN false; END IF;  -- exactly one of the two
    d := (e ->> 'days')::numeric;
    IF d <> trunc(d) OR d < 0 OR d > 365 OR d::int = ANY (seen) THEN RETURN false; END IF;
    IF e ? 'percent' THEN
      IF jsonb_typeof(e -> 'percent') <> 'number' THEN RETURN false; END IF;
      v := (e ->> 'percent')::numeric;
      IF v <> trunc(v) OR v < 0 OR v > 100 THEN RETURN false; END IF;
      IF e ? 'rental_only' AND jsonb_typeof(e -> 'rental_only') <> 'boolean' THEN RETURN false; END IF;
    ELSE
      IF e ? 'rental_only' OR jsonb_typeof(e -> 'amount') <> 'number' THEN RETURN false; END IF;
      v := (e ->> 'amount')::numeric;
      IF v < 0 OR v > 100000 OR v <> round(v, 2) THEN RETURN false; END IF;
    END IF;
    seen := seen || d::int;
  END LOOP;
  RETURN true;
END;
$$;

COMMIT;
