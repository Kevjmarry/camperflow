-- Migration 121: guest portal PR 3: guests ask for extras before pickup, staff approve
--
-- 1. company_settings.guest_addons_enabled: the company lets guests ask for extras on their trip
--    page (off by default; also needs the online_booking add-on).
-- 2. booking_addon_requests: what the guest asked for. extras = the wanted quantity per catalogue
--    extra after the change (never less than what is booked: guests only add; removals by phone),
--    package_id = a package to add (only when the booking has none). estimate = the guest's price
--    estimate from lib/booking/pricing.ts, for information only: staff approval prices it again.
--    At most one waiting request per booking. Nothing on the booking changes until a manager
--    approves; the staff route then saves the lines through the normal extras editor
--    (applySelection: prices, equipment, change log) and marks the request decided.
--    Staff of the company read; guests write only through the functions below.
-- 3. get_guest_addon_options(code, token): main guest link only. Whether it is on, whether it is
--    still open (confirmed booking, before pickup), the guest-choosable extras and packages for the
--    booking's vehicle, the price list for that vehicle, the booked lines, passengers, package
--    choices and the latest request.
-- 4. guest_request_addons(code, token, extras, package_id, estimate, note): send or change the
--    waiting request. Checks: only guest-choosable active extras / packages for the vehicle, never
--    less than booked, something actually added, and the needs / not-with rules (119).
--    guest_cancel_addon_request(code, token): withdraw the waiting request.
-- 5. decide_addon_request(request_id, status, reason): managers of the company; approve, or
--    decline with a reason the guest sees.
--
-- No service-role key. Rollback: supabase/rollback/121_rollback.sql

BEGIN;

-- ── 1. Setting ───────────────────────────────────────────────────────────────
ALTER TABLE public.company_settings
  ADD COLUMN guest_addons_enabled boolean NOT NULL DEFAULT false;

-- ── 2. Requests ──────────────────────────────────────────────────────────────
CREATE TABLE public.booking_addon_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_id     uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  extras         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(extras) = 'object'),
  package_id     uuid REFERENCES public.booking_charges(id) ON DELETE SET NULL,
  estimate       numeric(10,2) CHECK (estimate IS NULL OR estimate BETWEEN 0 AND 1000000),
  currency       text CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  guest_note     text CHECK (guest_note IS NULL OR char_length(guest_note) <= 500),
  decline_reason text CHECK (decline_reason IS NULL OR char_length(decline_reason) BETWEEN 3 AND 500),
  decided_by     uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'declined' OR decline_reason IS NOT NULL)
);
CREATE UNIQUE INDEX booking_addon_requests_one_pending ON public.booking_addon_requests (booking_id) WHERE status = 'pending';
CREATE INDEX booking_addon_requests_company ON public.booking_addon_requests (company_id, status);

ALTER TABLE public.booking_addon_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_addon_requests FROM anon;
CREATE POLICY booking_addon_requests_staff_select ON public.booking_addon_requests
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 3. Options for the guest ─────────────────────────────────────────────────
CREATE FUNCTION public.get_guest_addon_options(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b       record;
  v_s       record;
  v_tz      text;
  v_enabled boolean;
BEGIN
  SELECT b.id, b.company_id, b.vehicle_id, b.status::text AS status, b.pickup_at, b.return_at,
         b.adults, b.children, b.package_skip
    INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT s.guest_addons_enabled, s.booking_price_unit, s.booking_currency, s.company_timezone INTO v_s
    FROM public.company_settings s WHERE s.id = v_b.company_id;
  v_enabled := coalesce(v_s.guest_addons_enabled, false) AND public.company_has_addon(v_b.company_id, 'online_booking')
               AND v_b.vehicle_id IS NOT NULL AND v_b.pickup_at IS NOT NULL AND v_b.return_at IS NOT NULL;
  IF NOT v_enabled THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;
  v_tz := coalesce(nullif(v_s.company_timezone, ''), 'UTC');
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    v_tz := 'UTC';
  END IF;

  RETURN jsonb_build_object(
    'enabled',     true,
    'locked',      v_b.status <> 'confirmed' OR v_b.pickup_at < now(),
    'vehicle_id',  v_b.vehicle_id,
    'pickup_date', to_char((v_b.pickup_at AT TIME ZONE v_tz)::date, 'YYYY-MM-DD'),
    'return_date', to_char((v_b.return_at AT TIME ZONE v_tz)::date, 'YYYY-MM-DD'),
    'adults',      v_b.adults,
    'children',    v_b.children,
    'package_skip', coalesce(v_b.package_skip, '[]'::jsonb),
    'lines', coalesce((
      SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'charge_id', l.charge_id, 'catalog_extra_id', l.catalog_extra_id,
                                          'name_i18n', l.name_i18n, 'quantity', l.quantity,
                                          'included_quantity', l.included_quantity, 'amount', l.amount)
                       ORDER BY l.sort_order, l.created_at)
        FROM public.booking_extras l WHERE l.booking_id = v_b.id AND l.company_id = v_b.company_id), '[]'::jsonb),
    'extras', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'catalog_extra_id', c.catalog_extra_id, 'name', x.name, 'name_i18n', x.name_i18n,
               'description_i18n', x.description_i18n, 'category_id', x.category_id, 'item_type', x.item_type,
               'per_person', c.per_person, 'max_quantity', c.max_quantity, 'photo_path', x.photo_path,
               'requires', to_jsonb(x.requires), 'excludes', to_jsonb(x.excludes), 'needs_approval', x.needs_approval)
             ORDER BY x.sort_order, c.sort_order, c.created_at)
        FROM public.booking_charges c
        JOIN public.extras x ON x.id = c.catalog_extra_id AND x.company_id = c.company_id
       WHERE c.company_id = v_b.company_id AND c.kind = 'extra' AND c.active
         AND x.active AND x.selectable_by IN ('guest', 'both')
         AND NOT EXISTS (SELECT 1 FROM public.booking_charge_overrides o
                          WHERE o.charge_id = c.id AND o.company_id = c.company_id AND o.vehicle_id = v_b.vehicle_id AND o.disabled)), '[]'::jsonb),
    'packages', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', c.id, 'name_i18n', c.name_i18n, 'description_i18n', c.description_i18n,
               'items', coalesce((
                 SELECT jsonb_agg(jsonb_build_object('catalog_extra_id', i.catalog_extra_id, 'quantity', i.quantity,
                                                     'included_units', i.included_units, 'extension_amount', i.extension_amount,
                                                     'per_person', i.per_person, 'optional', i.optional))
                   FROM public.booking_package_items i WHERE i.package_id = c.id AND i.company_id = c.company_id), '[]'::jsonb))
             ORDER BY c.sort_order, c.created_at)
        FROM public.booking_charges c
       WHERE c.company_id = v_b.company_id AND c.kind = 'package' AND c.active
         AND NOT EXISTS (SELECT 1 FROM public.booking_charge_overrides o
                          WHERE o.charge_id = c.id AND o.company_id = c.company_id AND o.vehicle_id = v_b.vehicle_id AND o.disabled)), '[]'::jsonb),
    'rule_names', coalesce((
      SELECT jsonb_object_agg(x.id, jsonb_build_object('name', x.name, 'name_i18n', x.name_i18n))
        FROM public.extras x
       WHERE x.company_id = v_b.company_id AND x.active
         AND x.id IN (SELECT unnest(y.requires || y.excludes) FROM public.extras y
                       WHERE y.company_id = v_b.company_id AND y.active AND y.selectable_by IN ('guest', 'both'))), '{}'::jsonb),
    -- Price list for this vehicle (same shape as get_widget_pricing, 112).
    'pricing', jsonb_build_object(
      'unit',     coalesce(v_s.booking_price_unit, 'night'),
      'currency', coalesce(v_s.booking_currency, 'EUR'),
      'seasons', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', s.id, 'start_date', s.start_date, 'end_date', s.end_date, 'min_nights', s.min_nights) ORDER BY s.start_date)
          FROM public.rate_seasons s WHERE s.company_id = v_b.company_id), '[]'::jsonb),
      'rates', coalesce((
        SELECT jsonb_agg(jsonb_build_object('vehicle_id', r.vehicle_id, 'season_id', r.season_id, 'price', r.price, 'min_nights', r.min_nights))
          FROM public.vehicle_rates r WHERE r.company_id = v_b.company_id AND r.vehicle_id = v_b.vehicle_id), '[]'::jsonb),
      'charges', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'catalog_extra_id', c.catalog_extra_id,
                                            'name_i18n', c.name_i18n, 'description_i18n', c.description_i18n,
                                            'calc', c.calc, 'amount', c.amount, 'max_quantity', c.max_quantity,
                                            'per_person', c.per_person, 'vat_rate', c.vat_rate,
                                            'min_amount', c.min_amount, 'max_amount', c.max_amount)
                         ORDER BY c.sort_order, c.created_at)
          FROM public.booking_charges c WHERE c.company_id = v_b.company_id AND c.active), '[]'::jsonb),
      'overrides', coalesce((
        SELECT jsonb_agg(jsonb_build_object('charge_id', o.charge_id, 'vehicle_id', o.vehicle_id, 'disabled', o.disabled, 'amount', o.amount))
          FROM public.booking_charge_overrides o WHERE o.company_id = v_b.company_id AND o.vehicle_id = v_b.vehicle_id), '[]'::jsonb),
      'package_items', coalesce((
        SELECT jsonb_agg(jsonb_build_object('package_id', i.package_id, 'catalog_extra_id', i.catalog_extra_id,
                                            'quantity', i.quantity, 'included_units', i.included_units,
                                            'extension_amount', i.extension_amount, 'per_person', i.per_person, 'optional', i.optional))
          FROM public.booking_package_items i WHERE i.company_id = v_b.company_id), '[]'::jsonb)),
    'request', (
      SELECT jsonb_build_object('id', r.id, 'status', r.status, 'extras', r.extras, 'package_id', r.package_id,
                                'estimate', r.estimate, 'currency', r.currency, 'guest_note', r.guest_note,
                                'decline_reason', r.decline_reason, 'created_at', r.created_at, 'decided_at', r.decided_at)
        FROM public.booking_addon_requests r
       WHERE r.booking_id = v_b.id AND r.company_id = v_b.company_id
       ORDER BY r.created_at DESC LIMIT 1)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_guest_addon_options(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_addon_options(text, uuid) TO anon, authenticated;

-- ── 4a. Send or change the request ───────────────────────────────────────────
CREATE FUNCTION public.guest_request_addons(p_code text, p_token uuid, p_extras jsonb, p_package_id uuid,
                                            p_estimate numeric DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_b        record;
  v_current  jsonb := '{}'::jsonb;
  v_target   jsonb;
  v_cur_pkg  uuid;
  v_key      text;
  v_val      jsonb;
  v_qty      int;
  v_have     int;
  v_added    boolean := false;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_id       uuid;
BEGIN
  SELECT b.id, b.company_id, b.vehicle_id, b.status::text AS status, b.pickup_at, b.package_skip INTO v_b
    FROM public.bookings b
   WHERE b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT coalesce((SELECT s.guest_addons_enabled FROM public.company_settings s WHERE s.id = v_b.company_id), false)
     OR NOT public.company_has_addon(v_b.company_id, 'online_booking') OR v_b.vehicle_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  IF v_b.status <> 'confirmed' OR v_b.pickup_at IS NULL OR v_b.pickup_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'locked');
  END IF;
  IF p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(p_extras)) > 50
     OR char_length(coalesce(v_note, '')) > 500 OR (p_estimate IS NOT NULL AND (p_estimate < 0 OR p_estimate > 1000000)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- What is booked now: extras (including what the package covers) and the package.
  SELECT coalesce(jsonb_object_agg(l.catalog_extra_id, l.quantity + l.included_quantity), '{}'::jsonb) INTO v_current
    FROM public.booking_extras l
   WHERE l.booking_id = v_b.id AND l.company_id = v_b.company_id AND l.kind = 'extra' AND l.catalog_extra_id IS NOT NULL;
  SELECT l.charge_id INTO v_cur_pkg FROM public.booking_extras l
   WHERE l.booking_id = v_b.id AND l.company_id = v_b.company_id AND l.kind = 'package' LIMIT 1;

  v_target := v_current;
  FOR v_key, v_val IN SELECT * FROM jsonb_each(p_extras) LOOP
    IF jsonb_typeof(v_val) <> 'number' OR char_length(v_key) > 100 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
    END IF;
    v_qty := floor((v_val)::numeric)::int;
    v_have := coalesce((v_current ->> v_key)::int, 0);
    IF v_qty < 0 OR v_qty > 999 OR v_qty < v_have THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
    END IF;
    IF v_qty > v_have THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.booking_charges c
          JOIN public.extras x ON x.id = c.catalog_extra_id AND x.company_id = c.company_id
         WHERE c.company_id = v_b.company_id AND c.kind = 'extra' AND c.active AND c.catalog_extra_id = v_key
           AND x.active AND x.selectable_by IN ('guest', 'both')
           AND NOT EXISTS (SELECT 1 FROM public.booking_charge_overrides o
                            WHERE o.charge_id = c.id AND o.company_id = c.company_id AND o.vehicle_id = v_b.vehicle_id AND o.disabled)) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'not_available', 'extra', v_key);
      END IF;
      v_target := v_target || jsonb_build_object(v_key, v_qty);
      v_added := true;
    END IF;
  END LOOP;

  IF p_package_id IS NOT NULL THEN
    IF v_cur_pkg IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.booking_charges c
       WHERE c.id = p_package_id AND c.company_id = v_b.company_id AND c.kind = 'package' AND c.active
         AND NOT EXISTS (SELECT 1 FROM public.booking_charge_overrides o
                          WHERE o.charge_id = c.id AND o.company_id = c.company_id AND o.vehicle_id = v_b.vehicle_id AND o.disabled)) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_available');
    END IF;
    v_added := true;
  END IF;
  IF NOT v_added THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_change');
  END IF;

  IF public.extras_rules_problem(v_b.company_id, v_target, coalesce(v_cur_pkg, p_package_id), v_b.package_skip) IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'extras_rules');
  END IF;

  -- Only the additions are kept on the request (wanted quantity per changed extra).
  SELECT coalesce(jsonb_object_agg(t.key, t.value), '{}'::jsonb) INTO v_target
    FROM jsonb_each(v_target) t
   WHERE (t.value)::int > coalesce((v_current ->> t.key)::int, 0);

  UPDATE public.booking_addon_requests
     SET extras = v_target, package_id = p_package_id, estimate = round(p_estimate, 2),
         currency = (SELECT s.booking_currency FROM public.company_settings s WHERE s.id = v_b.company_id),
         guest_note = v_note, updated_at = now()
   WHERE booking_id = v_b.id AND company_id = v_b.company_id AND status = 'pending'
   RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    INSERT INTO public.booking_addon_requests (company_id, booking_id, extras, package_id, estimate, currency, guest_note)
    VALUES (v_b.company_id, v_b.id, v_target, p_package_id, round(p_estimate, 2),
            (SELECT s.booking_currency FROM public.company_settings s WHERE s.id = v_b.company_id), v_note)
    RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_request_addons(text, uuid, jsonb, uuid, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_request_addons(text, uuid, jsonb, uuid, numeric, text) TO anon, authenticated;

-- ── 4b. Withdraw the waiting request ─────────────────────────────────────────
CREATE FUNCTION public.guest_cancel_addon_request(p_code text, p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n int;
BEGIN
  UPDATE public.booking_addon_requests r
     SET status = 'cancelled', updated_at = now()
    FROM public.bookings b
   WHERE r.booking_id = b.id AND r.company_id = b.company_id AND r.status = 'pending'
     AND b.booking_number = p_code AND p_token IS NOT NULL AND b.guest_access_token = p_token;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN CASE WHEN v_n > 0 THEN jsonb_build_object('ok', true) ELSE jsonb_build_object('ok', false, 'error', 'not_found') END;
END;
$$;
REVOKE ALL ON FUNCTION public.guest_cancel_addon_request(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_cancel_addon_request(text, uuid) TO anon, authenticated;

-- ── 5. Managers decide ───────────────────────────────────────────────────────
CREATE FUNCTION public.decide_addon_request(p_request_id uuid, p_status text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  v_profile uuid;
  v_n       int;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  IF coalesce(p_status, '') NOT IN ('approved', 'declined') OR char_length(coalesce(v_reason, '')) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF p_status = 'declined' AND char_length(coalesce(v_reason, '')) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  UPDATE public.booking_addon_requests
     SET status = p_status, decline_reason = CASE WHEN p_status = 'declined' THEN v_reason END,
         decided_by = v_profile, decided_at = now(), updated_at = now()
   WHERE id = p_request_id AND company_id = v_company AND status = 'pending';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.decide_addon_request(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_addon_request(uuid, text, text) TO authenticated;

COMMIT;
