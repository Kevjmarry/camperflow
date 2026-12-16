-- 192: pricing rules (competitor onboarding, Merge A).
--
-- 1. Kilometres per van and season: vehicle_rates.km_per_day (empty = follow the van's default
--    row, then the company's mileage_km_per_day) and km_unlimited (this row is unlimited).
--    No allowance anywhere = unlimited, as before.
-- 2. Fee / extra / package conditions on booking_charges:
--      min_nights / max_nights  the charge applies (fee) or can be booked (extra, package) only
--                               for stays within this range, e.g. a short-stay fee under 5 nights;
--      free_from_nights         an extra is free from this many nights (e.g. e-bikes over 7 days);
--      rule_trigger             'weekend_holiday': a fee charged per pickup or return that falls
--                               on a weekend or a public holiday (holidays from the company's
--                               time zone, in the app);
--      unlimited_km             an extra that makes the booking's kilometres unlimited;
--      calc 'per_week'          amount × started weeks (booking_charges and booking_extras).
-- 3. Deposit by guest country: company_settings.deposit_home_countries (ISO codes) and
--    deposit_foreign_amount, used when the renter's check-in country is outside the list.
-- 4. booking_km_terms(booking): the booking's km allowance (per day of each season, the van's
--    default, the company default; unlimited by a row or an unlimited-km extra), the odometer at
--    handover and return, km over the allowance and their price. Internal (no grants);
--    get_booking_km_terms(booking) for staff of the booking's company.
-- 5. Price lists: get_widget_pricing and get_guest_addon_options also send the new rate and charge
--    fields and the company's km default and time zone ('rules'); get_guest_trip_info shows the
--    booking's own allowance. Patched in place (same method as 141 / 170): one match each.
-- No service-role key. Rollback: supabase/rollback/192_rollback.sql

BEGIN;

-- ── 1. Kilometres per van and season ─────────────────────────────────────────
ALTER TABLE public.vehicle_rates
  ADD COLUMN IF NOT EXISTS km_per_day   integer CHECK (km_per_day IS NULL OR km_per_day BETWEEN 1 AND 5000),
  ADD COLUMN IF NOT EXISTS km_unlimited boolean NOT NULL DEFAULT false;

-- ── 2. Charge conditions ─────────────────────────────────────────────────────
ALTER TABLE public.booking_charges
  ADD COLUMN IF NOT EXISTS min_nights       integer CHECK (min_nights IS NULL OR min_nights BETWEEN 1 AND 365),
  ADD COLUMN IF NOT EXISTS max_nights       integer CHECK (max_nights IS NULL OR max_nights BETWEEN 1 AND 365),
  ADD COLUMN IF NOT EXISTS free_from_nights integer CHECK (free_from_nights IS NULL OR free_from_nights BETWEEN 1 AND 365),
  ADD COLUMN IF NOT EXISTS rule_trigger     text    CHECK (rule_trigger IS NULL OR rule_trigger = 'weekend_holiday'),
  ADD COLUMN IF NOT EXISTS unlimited_km     boolean NOT NULL DEFAULT false;
ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_nights_range CHECK (min_nights IS NULL OR max_nights IS NULL OR min_nights <= max_nights),
  ADD CONSTRAINT booking_charges_trigger_fee  CHECK (rule_trigger IS NULL OR kind = 'fee'),
  ADD CONSTRAINT booking_charges_km_extra     CHECK (NOT unlimited_km OR kind = 'extra'),
  ADD CONSTRAINT booking_charges_free_extra   CHECK (free_from_nights IS NULL OR kind = 'extra');

-- calc 'per_week' on charges and on saved booking lines.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conrelid::regclass AS tbl, conname FROM pg_constraint
     WHERE conrelid IN ('public.booking_charges'::regclass, 'public.booking_extras'::regclass) AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%calc%per_booking%per_unit%percent%free%'
       AND pg_get_constraintdef(oid) NOT ILIKE '%per_week%'
       AND pg_get_constraintdef(oid) NOT ILIKE '%amount%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;
ALTER TABLE public.booking_charges
  ADD CONSTRAINT booking_charges_calc_check CHECK (calc IN ('per_booking', 'per_unit', 'percent', 'free', 'per_week'));
ALTER TABLE public.booking_extras
  ADD CONSTRAINT booking_extras_calc_check CHECK (calc IS NULL OR calc IN ('per_booking', 'per_unit', 'percent', 'free', 'per_week'));

-- ── 3. Deposit by guest country ──────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS deposit_home_countries text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(deposit_home_countries) <= 60
           AND array_to_string(deposit_home_countries, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$'),
  ADD COLUMN IF NOT EXISTS deposit_foreign_amount numeric(10,2)
    CHECK (deposit_foreign_amount IS NULL OR (deposit_foreign_amount >= 0 AND deposit_foreign_amount <= 1000000));

-- ── 4. A booking's kilometres ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.booking_km_terms(p_booking_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_b        record;
  v_s        record;
  v_base     record;
  v_row      record;
  v_tz       text;
  v_d0       date;
  v_units    integer;
  v_total    integer := 0;
  v_unl      boolean := false;
  v_extra    boolean;
  v_hand     integer;
  v_ret      integer;
  v_driven   integer;
  v_over     integer;
BEGIN
  SELECT b.id, b.company_id, b.vehicle_id, b.pickup_at, b.return_at, b.staff_metadata
    INTO v_b FROM public.bookings b WHERE b.id = p_booking_id;
  IF NOT FOUND OR v_b.pickup_at IS NULL OR v_b.return_at IS NULL THEN RETURN NULL; END IF;
  SELECT s.booking_price_unit, s.booking_currency, s.mileage_km_per_day, s.mileage_extra_km_price, s.company_timezone
    INTO v_s FROM public.company_settings s WHERE s.id = v_b.company_id;
  v_tz := coalesce(nullif(v_s.company_timezone, ''), 'UTC');
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN v_tz := 'UTC'; END IF;
  v_d0 := (v_b.pickup_at AT TIME ZONE v_tz)::date;
  v_units := greatest(1, ((v_b.return_at AT TIME ZONE v_tz)::date - v_d0)
                         + CASE WHEN coalesce(v_s.booking_price_unit, 'night') = 'day' THEN 1 ELSE 0 END);

  SELECT r.km_per_day, r.km_unlimited INTO v_base
    FROM public.vehicle_rates r
   WHERE r.vehicle_id = v_b.vehicle_id AND r.company_id = v_b.company_id AND r.season_id IS NULL;

  -- An unlimited-km extra booked (on its own or inside a package).
  SELECT EXISTS (
    SELECT 1 FROM public.booking_extras l
      JOIN public.booking_charges c ON c.company_id = l.company_id AND c.kind = 'extra'
                                   AND c.catalog_extra_id = l.catalog_extra_id AND c.unlimited_km
     WHERE l.booking_id = v_b.id AND l.company_id = v_b.company_id AND l.quantity + l.included_quantity > 0
  ) INTO v_extra;

  IF v_extra THEN
    v_unl := true;
  ELSE
    FOR i IN 0 .. v_units - 1 LOOP
      SELECT r.km_per_day, r.km_unlimited INTO v_row
        FROM public.vehicle_rates r
        JOIN public.rate_season_ranges rr ON rr.season_id = r.season_id AND rr.company_id = r.company_id
       WHERE r.vehicle_id = v_b.vehicle_id AND r.company_id = v_b.company_id
         AND v_d0 + i BETWEEN rr.start_date AND rr.end_date
       LIMIT 1;
      IF FOUND AND v_row.km_unlimited THEN v_unl := true; EXIT;
      ELSIF FOUND AND v_row.km_per_day IS NOT NULL THEN v_total := v_total + v_row.km_per_day;
      ELSIF coalesce(v_base.km_unlimited, false) THEN v_unl := true; EXIT;
      ELSIF v_base.km_per_day IS NOT NULL THEN v_total := v_total + v_base.km_per_day;
      ELSIF v_s.mileage_km_per_day IS NOT NULL THEN v_total := v_total + v_s.mileage_km_per_day;
      ELSE v_unl := true; EXIT;
      END IF;
    END LOOP;
  END IF;

  v_hand := CASE WHEN (v_b.staff_metadata -> 'handover_vehicle_data' ->> 'km') ~ '^[0-9]{1,7}$'
                 THEN (v_b.staff_metadata -> 'handover_vehicle_data' ->> 'km')::int END;
  v_ret  := CASE WHEN (v_b.staff_metadata -> 'return_vehicle_data' ->> 'km') ~ '^[0-9]{1,7}$'
                 THEN (v_b.staff_metadata -> 'return_vehicle_data' ->> 'km')::int END;
  v_driven := CASE WHEN v_hand IS NOT NULL AND v_ret IS NOT NULL AND v_ret >= v_hand THEN v_ret - v_hand END;
  v_over := CASE WHEN v_driven IS NOT NULL AND NOT v_unl THEN greatest(0, v_driven - v_total) END;

  RETURN jsonb_build_object(
    'unlimited',      v_unl,
    'by_extra',       v_extra,
    'allowance',      CASE WHEN v_unl THEN NULL ELSE v_total END,
    'km_per_day',     CASE WHEN v_unl THEN NULL ELSE round(v_total::numeric / v_units)::int END,
    'units',          v_units,
    'extra_km_price', v_s.mileage_extra_km_price,
    'currency',       coalesce(v_s.booking_currency, 'EUR'),
    'handover_km',    v_hand,
    'return_km',      v_ret,
    'driven',         v_driven,
    'over_km',        v_over,
    'over_cost',      CASE WHEN v_over IS NOT NULL AND v_s.mileage_extra_km_price IS NOT NULL
                           THEN round(v_over * v_s.mileage_extra_km_price, 2) END);
END;
$$;
REVOKE ALL ON FUNCTION public.booking_km_terms(uuid) FROM PUBLIC, anon, authenticated;

-- Staff of the booking's company.
CREATE OR REPLACE FUNCTION public.get_booking_km_terms(p_booking_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bookings b
                  WHERE b.id = p_booking_id AND b.company_id = public.current_staff_company_id()) THEN
    RETURN NULL;
  END IF;
  RETURN public.booking_km_terms(p_booking_id);
END;
$$;
REVOKE ALL ON FUNCTION public.get_booking_km_terms(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_booking_km_terms(uuid) TO authenticated;

-- The company's km default and time zone for the public price lists. Internal (no grants).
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

-- ── 5. Patch the live price lists and the guest trip info ───────────────────
DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.get_widget_pricing(uuid)', 1,
       '''price'',\s*r\.price,\s*''min_nights'',\s*r\.min_nights\)',
       '''price'', r.price, ''min_nights'', r.min_nights, ''km_per_day'', r.km_per_day, ''km_unlimited'', r.km_unlimited)'),
      ('public.get_widget_pricing(uuid)', 2,
       '''min_amount'',\s*c\.min_amount,\s*''max_amount'',\s*c\.max_amount\)',
       '''min_amount'', c.min_amount, ''max_amount'', c.max_amount, ''min_nights'', c.min_nights, ''max_nights'', c.max_nights, ''free_from_nights'', c.free_from_nights, ''rule_trigger'', c.rule_trigger, ''unlimited_km'', c.unlimited_km)'),
      ('public.get_widget_pricing(uuid)', 3,
       '''unit'',\s*cs\.booking_price_unit,',
       '''rules'', public.pricing_company_rules(cs.id), ''unit'', cs.booking_price_unit,'),
      ('public.get_guest_addon_options(text, uuid)', 1,
       '''price'',\s*r\.price,\s*''min_nights'',\s*r\.min_nights\)',
       '''price'', r.price, ''min_nights'', r.min_nights, ''km_per_day'', r.km_per_day, ''km_unlimited'', r.km_unlimited)'),
      ('public.get_guest_addon_options(text, uuid)', 2,
       '''min_amount'',\s*c\.min_amount,\s*''max_amount'',\s*c\.max_amount\)',
       '''min_amount'', c.min_amount, ''max_amount'', c.max_amount, ''min_nights'', c.min_nights, ''max_nights'', c.max_nights, ''free_from_nights'', c.free_from_nights, ''rule_trigger'', c.rule_trigger, ''unlimited_km'', c.unlimited_km)'),
      ('public.get_guest_addon_options(text, uuid)', 3,
       '''unit'',\s*coalesce\(v_s\.booking_price_unit,\s*''night''\),',
       '''rules'', public.pricing_company_rules(v_b.company_id), ''unit'', coalesce(v_s.booking_price_unit, ''night''),'),
      ('public.get_guest_trip_info(text, uuid)', 1,
       '''km_per_day'',\s*s\.mileage_km_per_day,',
       '''km_per_day'', CASE WHEN b.pickup_at IS NULL OR b.return_at IS NULL THEN s.mileage_km_per_day ELSE (public.booking_km_terms(b.id) ->> ''km_per_day'')::int END, ''included_km'', (public.booking_km_terms(b.id) ->> ''allowance'')::int, ''unlimited'', coalesce((public.booking_km_terms(b.id) ->> ''unlimited'')::boolean, s.mileage_km_per_day IS NULL),')
    ) AS t(fn, step, pat, rep)
    ORDER BY fn, step
  LOOP
    def := pg_get_functiondef(item.fn::regprocedure);
    SELECT count(*) INTO n FROM regexp_matches(def, item.pat, 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION '% (step %): expected exactly one match, found %; the live definition differs', item.fn, item.step, n;
    END IF;
    EXECUTE regexp_replace(def, item.pat, item.rep);
  END LOOP;
END
$$;

COMMIT;
