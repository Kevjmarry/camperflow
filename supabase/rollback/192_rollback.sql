-- Rollback for migration 192: the price lists and guest trip info lose the added fields (patched
-- back in place, one match each), the helper functions and new columns are dropped, calc
-- 'per_week' is removed again (charges and booking lines using it are switched to per_booking).
BEGIN;

DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.get_widget_pricing(uuid)',
       ', ''km_per_day'', r\.km_per_day, ''km_unlimited'', r\.km_unlimited\)', ')'),
      ('public.get_widget_pricing(uuid)',
       ', ''min_nights'', c\.min_nights, ''max_nights'', c\.max_nights, ''free_from_nights'', c\.free_from_nights, ''rule_trigger'', c\.rule_trigger, ''unlimited_km'', c\.unlimited_km\)', ')'),
      ('public.get_widget_pricing(uuid)',
       '''rules'', public\.pricing_company_rules\(cs\.id\), ', ''),
      ('public.get_guest_addon_options(text, uuid)',
       ', ''km_per_day'', r\.km_per_day, ''km_unlimited'', r\.km_unlimited\)', ')'),
      ('public.get_guest_addon_options(text, uuid)',
       ', ''min_nights'', c\.min_nights, ''max_nights'', c\.max_nights, ''free_from_nights'', c\.free_from_nights, ''rule_trigger'', c\.rule_trigger, ''unlimited_km'', c\.unlimited_km\)', ')'),
      ('public.get_guest_addon_options(text, uuid)',
       '''rules'', public\.pricing_company_rules\(v_b\.company_id\), ', ''),
      ('public.get_guest_trip_info(text, uuid)',
       '''km_per_day'', CASE WHEN b\.pickup_at IS NULL OR b\.return_at IS NULL THEN s\.mileage_km_per_day ELSE \(public\.booking_km_terms\(b\.id\) ->> ''km_per_day''\)::int END, ''included_km'', \(public\.booking_km_terms\(b\.id\) ->> ''allowance''\)::int, ''unlimited'', coalesce\(\(public\.booking_km_terms\(b\.id\) ->> ''unlimited''\)::boolean, s\.mileage_km_per_day IS NULL\),',
       '''km_per_day'',     s.mileage_km_per_day,')
    ) AS t(fn, pat, rep)
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    SELECT count(*) INTO n FROM regexp_matches(def, item.pat, 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION '%: expected exactly one match, found %', item.fn, n;
    END IF;
    EXECUTE regexp_replace(def, item.pat, item.rep);
  END LOOP;
END
$$;

DROP FUNCTION IF EXISTS public.get_booking_km_terms(uuid);
DROP FUNCTION IF EXISTS public.booking_km_terms(uuid);
DROP FUNCTION IF EXISTS public.pricing_company_rules(uuid);

UPDATE public.booking_charges SET calc = 'per_booking' WHERE calc = 'per_week';
UPDATE public.booking_extras  SET calc = 'per_booking' WHERE calc = 'per_week';
ALTER TABLE public.booking_charges DROP CONSTRAINT IF EXISTS booking_charges_calc_check;
ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_calc_check CHECK (calc IN ('per_booking', 'per_unit', 'percent', 'free'));
ALTER TABLE public.booking_extras DROP CONSTRAINT IF EXISTS booking_extras_calc_check;
ALTER TABLE public.booking_extras
  ADD CONSTRAINT booking_extras_calc_check CHECK (calc IS NULL OR calc IN ('per_booking', 'per_unit', 'percent', 'free'));

ALTER TABLE public.booking_charges
  DROP CONSTRAINT IF EXISTS booking_charges_nights_range,
  DROP CONSTRAINT IF EXISTS booking_charges_trigger_fee,
  DROP CONSTRAINT IF EXISTS booking_charges_km_extra,
  DROP CONSTRAINT IF EXISTS booking_charges_free_extra,
  DROP COLUMN IF EXISTS min_nights,
  DROP COLUMN IF EXISTS max_nights,
  DROP COLUMN IF EXISTS free_from_nights,
  DROP COLUMN IF EXISTS rule_trigger,
  DROP COLUMN IF EXISTS unlimited_km;

ALTER TABLE public.vehicle_rates
  DROP COLUMN IF EXISTS km_per_day,
  DROP COLUMN IF EXISTS km_unlimited;

ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS deposit_home_countries,
  DROP COLUMN IF EXISTS deposit_foreign_amount;

COMMIT;
