-- 193: loyalty tiers, discounts that add up, cancellation scale (competitor onboarding, Merge B).
--
-- 1. Loyalty tiers on the returning-guest discount (125): company_settings.rebook_discount_tiers
--    = [{"trips": N, "percent": P}, …]: from the guest's Nth trip with the company, P % instead of
--    the base rebook_discount_percent. The trip number = the client's completed bookings in this
--    company + 1 (client = bookings.customer_id, matched by e-mail then phone when bookings are
--    saved); a booking without a client counts as 1 trip. rebook_percent(booking) gives the %;
--    get_guest_rebook, get_rebook_offer and apply_rebook_discount use it (patched in place).
-- 2. Discounts that add up: company_settings.discount_stack_mode 'best' (one wins, as before) or
--    'add' (every fitting discount adds up, the returning-guest one included), with an optional
--    cap discount_stack_max_percent (% of the rental price). get_widget_discounts sends 'stack';
--    apply_request_discounts() attaches several company discounts to a request in 'add' mode
--    (same checks as apply_request_discount, 173), also next to a returning-guest discount.
-- 3. Cancellation scale: company_settings.cancellation_tiers = [{"days": D, "percent": P}, …]:
--    cancelled D or more days before pickup → P % of the price is kept (the row with the largest
--    D that fits). Sent to the widget and guest add-ons via pricing_company_rules ('cancellation')
--    and to the guest trip info. Staff see the fee and a suggested refund when cancelling; nothing
--    is refunded automatically.
-- No service-role key. Rollback: supabase/rollback/193_rollback.sql

BEGIN;

-- ── Checks for the two lists ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.valid_rebook_tiers(p jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE e jsonb; seen int[] := '{}'; n numeric; v numeric;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 10 THEN RETURN false; END IF;
  FOR e IN SELECT * FROM jsonb_array_elements(p) LOOP
    IF jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'trips') <> 'number' OR jsonb_typeof(e -> 'percent') <> 'number' THEN RETURN false; END IF;
    n := (e ->> 'trips')::numeric; v := (e ->> 'percent')::numeric;
    IF n <> trunc(n) OR n < 2 OR n > 100 OR v < 1 OR v > 50 OR v * 10 <> trunc(v * 10) OR n::int = ANY (seen) THEN RETURN false; END IF;
    seen := seen || n::int;
  END LOOP;
  RETURN true;
END;
$$;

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

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS rebook_discount_tiers      jsonb NOT NULL DEFAULT '[]'::jsonb
    CONSTRAINT company_settings_rebook_tiers_check CHECK (public.valid_rebook_tiers(rebook_discount_tiers)),
  ADD COLUMN IF NOT EXISTS discount_stack_mode        text NOT NULL DEFAULT 'best'
    CONSTRAINT company_settings_stack_mode_check CHECK (discount_stack_mode IN ('best', 'add')),
  ADD COLUMN IF NOT EXISTS discount_stack_max_percent numeric(4,1)
    CONSTRAINT company_settings_stack_max_check CHECK (discount_stack_max_percent IS NULL OR discount_stack_max_percent BETWEEN 1 AND 90),
  ADD COLUMN IF NOT EXISTS cancellation_tiers         jsonb NOT NULL DEFAULT '[]'::jsonb
    CONSTRAINT company_settings_cancellation_tiers_check CHECK (public.valid_cancellation_tiers(cancellation_tiers));

-- ── 1. The returning-guest % for a finished booking ──────────────────────────
CREATE OR REPLACE FUNCTION public.rebook_percent(p_booking_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_b     record;
  v_s     record;
  v_trips int;
  v_tier  numeric;
BEGIN
  SELECT b.id, b.company_id, b.customer_id INTO v_b FROM public.bookings b WHERE b.id = p_booking_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT s.rebook_discount_percent, s.rebook_discount_tiers INTO v_s FROM public.company_settings s WHERE s.id = v_b.company_id;
  IF v_b.customer_id IS NULL THEN
    v_trips := 1;
  ELSE
    SELECT count(*) INTO v_trips FROM public.bookings b
     WHERE b.company_id = v_b.company_id AND b.customer_id = v_b.customer_id AND b.status = 'completed';
    v_trips := greatest(v_trips, 1);
  END IF;
  -- The next trip is number v_trips + 1: the tier with the largest "trips" that fits.
  SELECT (t ->> 'percent')::numeric INTO v_tier
    FROM jsonb_array_elements(coalesce(v_s.rebook_discount_tiers, '[]'::jsonb)) t
   WHERE (t ->> 'trips')::int <= v_trips + 1
   ORDER BY (t ->> 'trips')::int DESC
   LIMIT 1;
  RETURN coalesce(v_tier, v_s.rebook_discount_percent);
END;
$$;
REVOKE ALL ON FUNCTION public.rebook_percent(uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. Cancellation scale in the public price lists ('rules', migration 192) ─
CREATE OR REPLACE FUNCTION public.pricing_company_rules(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object('km_per_day', s.mileage_km_per_day, 'extra_km_price', s.mileage_extra_km_price,
                            'timezone', s.company_timezone, 'cancellation', s.cancellation_tiers)
    FROM public.company_settings s WHERE s.id = p_company_id
$$;
REVOKE ALL ON FUNCTION public.pricing_company_rules(uuid) FROM PUBLIC, anon, authenticated;

-- ── 2. Several company discounts on one request ('add' mode) ─────────────────
CREATE OR REPLACE FUNCTION public.apply_request_discounts(p_request_id uuid, p_token uuid, p_discount_ids uuid[], p_amount numeric, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r     record;
  v_d     record;
  v_today date;
  v_ahead int;
  v_names text[] := '{}';
  v_main  uuid;
  v_ids   uuid[];
BEGIN
  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_discount_ids, '{}')) x WHERE x IS NOT NULL);
  IF p_request_id IS NULL OR p_token IS NULL OR cardinality(v_ids) = 0 OR cardinality(v_ids) > 20
     OR p_amount IS NULL OR p_amount < 0 OR p_amount > 100000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.vehicle_id, r.pickup_date, r.return_date,
         r.rebook_booking_id, r.discount_id INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token
   FOR UPDATE;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.discount_id IS NOT NULL
     OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT public.company_has_addon(v_r.company_id, 'online_booking')
     OR NOT EXISTS (SELECT 1 FROM public.company_settings s WHERE s.id = v_r.company_id AND s.discount_stack_mode = 'add') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  v_today := (public.get_company_now(v_r.company_id) AT TIME ZONE public.company_tz(v_r.company_id))::date;
  v_ahead := v_r.pickup_date - v_today;
  FOR v_d IN SELECT d.* FROM public.discounts d WHERE d.id = ANY (v_ids) AND d.company_id = v_r.company_id AND d.active ORDER BY d.created_at LOOP
    IF (v_d.code IS NOT NULL AND v_d.code IS DISTINCT FROM upper(btrim(coalesce(p_code, ''))))
       OR (v_d.valid_from IS NOT NULL AND v_today < v_d.valid_from)
       OR (v_d.valid_to IS NOT NULL AND v_today > v_d.valid_to)
       OR (v_d.min_nights IS NOT NULL AND (v_r.return_date - v_r.pickup_date) < v_d.min_nights)
       OR (v_d.min_days_ahead IS NOT NULL AND v_ahead < v_d.min_days_ahead)
       OR (v_d.max_days_ahead IS NOT NULL AND v_ahead > v_d.max_days_ahead)
       OR (v_d.pickup_from IS NOT NULL AND v_r.pickup_date < v_d.pickup_from)
       OR (v_d.pickup_to IS NOT NULL AND v_r.pickup_date > v_d.pickup_to)
       OR (v_d.vehicle_ids IS NOT NULL AND cardinality(v_d.vehicle_ids) > 0 AND NOT (v_r.vehicle_id = ANY (v_d.vehicle_ids))) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
    END IF;
    IF v_d.max_uses IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('discount:' || v_d.id::text));
      IF public.discount_uses(v_d.id, v_r.id) >= v_d.max_uses THEN
        RETURN jsonb_build_object('ok', false, 'error', 'used_up');
      END IF;
    END IF;
    v_names := v_names || v_d.name;
    -- The request keeps one discount id: a code discount first (its uses are counted), else the first.
    IF v_main IS NULL OR v_d.code IS NOT NULL THEN v_main := v_d.id; END IF;
  END LOOP;
  IF cardinality(v_names) <> cardinality(v_ids) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_valid');
  END IF;
  UPDATE public.booking_requests
     SET discount_id = v_main, discount_name = left(array_to_string(v_names, ' + '), 200),
         discount_percent = NULL,
         discount_amount = round(p_amount, 2) -- the total of every discount (and the returning-guest one)
   WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_request_discounts(uuid, uuid, uuid[], numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_request_discounts(uuid, uuid, uuid[], numeric, text) TO anon, authenticated;

-- ── Patch live functions in place (same method as 141 / 170 / 192): one match each ─
DO $$
DECLARE
  item record;
  def  text;
  n    int;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('public.get_guest_rebook(text, uuid)', 1,
       '''percent'',\s*v_s\.percent,',
       '''percent'', public.rebook_percent(v_b.id),'),
      ('public.get_rebook_offer(uuid, uuid)', 1,
       'jsonb_build_object\(''percent'',\s*v_s\.percent,',
       'jsonb_build_object(''percent'', public.rebook_percent(v_b.id),'),
      ('public.apply_rebook_discount(uuid, uuid, uuid, numeric)', 1,
       'discount_percent\s*=\s*v_s\.percent,',
       'discount_percent = public.rebook_percent(v_b.id),'),
      ('public.apply_rebook_discount(uuid, uuid, uuid, numeric)', 2,
       '''ok'',\s*true,\s*''percent'',\s*v_s\.percent\)',
       '''ok'', true, ''percent'', public.rebook_percent(v_b.id))'),
      ('public.get_widget_discounts(uuid)', 1,
       '''has_codes'',',
       '''stack'', (SELECT jsonb_build_object(''mode'', x.discount_stack_mode, ''max_percent'', x.discount_stack_max_percent) FROM public.company_settings x WHERE x.id = cs.id), ''has_codes'','),
      ('public.get_guest_trip_info(text, uuid)', 1,
       '''arrival_enabled'',\s*coalesce\(s\.guest_arrival_form_enabled,\s*false\),',
       '''cancellation'', coalesce(s.cancellation_tiers, ''[]''::jsonb), ''arrival_enabled'', coalesce(s.guest_arrival_form_enabled, false),')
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
