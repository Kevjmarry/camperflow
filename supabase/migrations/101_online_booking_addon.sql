-- Migration 101: "Online booking" add-on (follows the booking system, PRs 1–7)
--
-- Decided 2026-12-03: two add-ons. "Availability widget" (calendar + enquiry form) and
-- "Online booking" (booking requests, widget prices, extras/packages, Requests page, iCal export).
-- Every existing company gets online_booking free (grandfathered); companies created later start
-- without it (sign-up adds no add-on rows), and CamperFlow switches it on per customer.
--
-- What it does:
--   - company_has_addon(company, key): true when company_addons has the add-on enabled.
--   - Seeds online_booking (enabled, included in plan) for every existing company.
--   - Enforces it in the database, not only in the app — each public function below is the live
--     definition (096/097/098/100) with ONE added condition, the add-on check:
--       get_widget_pricing           → no prices in the widget without the add-on
--       submit_booking_request       → 'disabled' without the add-on
--       get_widget_request_options   → NULL (= enquiry form) without the add-on
--       get_vehicle_ical             → link answers "not found" without the add-on
--
-- Rollback: supabase/rollback/101_rollback.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.company_has_addon(p_company_id uuid, p_addon_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.company_addons a
    WHERE a.company_id = p_company_id AND a.addon_key = p_addon_key AND a.enabled
  )
$$;

REVOKE ALL ON FUNCTION public.company_has_addon(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_has_addon(uuid, text) TO authenticated;

INSERT INTO public.company_addons (company_id, addon_key, enabled, included_in_plan, activated_at)
SELECT id, 'online_booking', true, true, now()
FROM public.companies
ON CONFLICT (company_id, addon_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.get_widget_pricing(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cs AS (
    SELECT id, booking_price_unit, booking_currency, widget_vehicle_ids
    FROM   public.company_settings
    WHERE  id = p_company_id
      AND  widget_public_enabled = true
      AND  widget_show_prices = true
      AND  public.company_has_addon(id, 'online_booking')
  ),
  veh AS (
    SELECT v.id
    FROM   public.vehicles v
    JOIN   cs ON v.company_id = cs.id
    WHERE  cs.widget_vehicle_ids IS NULL
       OR  cardinality(cs.widget_vehicle_ids) = 0
       OR  v.id = ANY (cs.widget_vehicle_ids)
  )
  SELECT jsonb_build_object(
    'unit',     cs.booking_price_unit,
    'currency', cs.booking_currency,
    'seasons', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'start_date', s.start_date, 'end_date', s.end_date,
                                          'min_nights', s.min_nights) ORDER BY s.start_date)
      FROM public.rate_seasons s WHERE s.company_id = cs.id), '[]'::jsonb),
    'rates', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('vehicle_id', r.vehicle_id, 'season_id', r.season_id,
                                          'price', r.price, 'min_nights', r.min_nights))
      FROM public.vehicle_rates r WHERE r.company_id = cs.id AND r.vehicle_id IN (SELECT id FROM veh)), '[]'::jsonb),
    'charges', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'catalog_extra_id', c.catalog_extra_id,
                                          'name_i18n', c.name_i18n, 'description_i18n', c.description_i18n,
                                          'calc', c.calc, 'amount', c.amount, 'max_quantity', c.max_quantity)
                       ORDER BY c.sort_order, c.created_at)
      FROM public.booking_charges c WHERE c.company_id = cs.id AND c.active), '[]'::jsonb),
    'overrides', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('charge_id', o.charge_id, 'vehicle_id', o.vehicle_id,
                                          'disabled', o.disabled, 'amount', o.amount))
      FROM public.booking_charge_overrides o WHERE o.company_id = cs.id AND o.vehicle_id IN (SELECT id FROM veh)), '[]'::jsonb),
    'package_items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('package_id', i.package_id, 'catalog_extra_id', i.catalog_extra_id,
                                          'quantity', i.quantity))
      FROM public.booking_package_items i WHERE i.company_id = cs.id), '[]'::jsonb)
  )
  FROM cs
$$;
REVOKE ALL ON FUNCTION public.get_widget_pricing(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_pricing(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_booking_request(
  p_company_id      uuid,
  p_vehicle_id      uuid,
  p_pickup_date     date,
  p_return_date     date,
  p_guest_name      text,
  p_guest_email     text,
  p_guest_phone     text  DEFAULT NULL,
  p_message         text  DEFAULT NULL,
  p_locale          text  DEFAULT 'en',
  p_extras          jsonb DEFAULT '{}'::jsonb,
  p_package_id      uuid  DEFAULT NULL,
  p_estimated_total numeric DEFAULT NULL,
  p_source          text  DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings record;
  v_tz       text;
  v_today    date;
  v_email    text := lower(btrim(coalesce(p_guest_email, '')));
  v_name     text := btrim(coalesce(p_guest_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_guest_phone, '')), '');
  v_message  text := nullif(btrim(coalesce(p_message, '')), '');
  v_id       uuid;
  v_token    uuid;
BEGIN
  SELECT cs.booking_requests_enabled, cs.widget_public_enabled, cs.widget_vehicle_ids,
         cs.company_timezone, cs.booking_currency
    INTO v_settings
    FROM public.company_settings cs
   WHERE cs.id = p_company_id;

  IF NOT FOUND OR NOT v_settings.booking_requests_enabled OR NOT v_settings.widget_public_enabled
     OR NOT public.company_has_addon(p_company_id, 'online_booking') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.vehicles v
     WHERE v.id = p_vehicle_id AND v.company_id = p_company_id
       AND (v_settings.widget_vehicle_ids IS NULL
            OR cardinality(v_settings.widget_vehicle_ids) = 0
            OR v.id = ANY (v_settings.widget_vehicle_ids))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_vehicle');
  END IF;

  -- Input
  v_tz := coalesce(nullif(v_settings.company_timezone, ''), 'UTC');
  BEGIN
    v_today := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN others THEN
    v_today := (now() AT TIME ZONE 'UTC')::date;
    v_tz := 'UTC';
  END;

  IF p_pickup_date IS NULL OR p_return_date IS NULL
     OR p_return_date <= p_pickup_date
     OR p_pickup_date < v_today
     OR p_return_date - p_pickup_date > 365 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_dates');
  END IF;

  IF char_length(v_name) NOT BETWEEN 1 AND 200
     OR char_length(v_email) > 254 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR char_length(coalesce(v_phone, '')) > 50
     OR char_length(coalesce(v_message, '')) > 2000
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 2000
     OR (p_estimated_total IS NOT NULL AND (p_estimated_total < 0 OR p_estimated_total > 99999999))
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF p_package_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.booking_charges c
     WHERE c.id = p_package_id AND c.company_id = p_company_id AND c.kind = 'package' AND c.active
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- One request at a time per vehicle while we check and insert.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_vehicle_id::text, 97));

  -- Stale pending requests stop holding dates.
  UPDATE public.booking_requests
     SET status = 'expired', updated_at = now()
   WHERE vehicle_id = p_vehicle_id AND status = 'pending' AND expires_at <= now();

  -- Spam limits.
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.status = 'pending'
         AND lower(r.guest_email) = v_email) >= 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.created_at > now() - interval '1 hour') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  -- Dates free? Bookings: pickup day up to (not including) the return day.
  -- Vehicle blocks: every day they touch.
  IF EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.company_id = p_company_id AND b.vehicle_id = p_vehicle_id
       AND b.status <> 'cancelled'
       AND daterange((b.pickup_at AT TIME ZONE v_tz)::date,
                     greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1), '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.vehicle_blocks k
     WHERE k.company_id = p_company_id AND k.vehicle_id = p_vehicle_id
       AND daterange((k.start_at AT TIME ZONE v_tz)::date,
                     ((k.end_at - interval '1 microsecond') AT TIME ZONE v_tz)::date + 1, '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.booking_requests r
     WHERE r.vehicle_id = p_vehicle_id AND r.status IN ('pending', 'confirmed')
       AND daterange(r.pickup_date, r.return_date, '[)') && daterange(p_pickup_date, p_return_date, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  END IF;

  INSERT INTO public.booking_requests (
    company_id, vehicle_id, pickup_date, return_date, guest_name, guest_email, guest_phone,
    message, locale, extras, package_id, estimated_total, currency, source
  ) VALUES (
    p_company_id, p_vehicle_id, p_pickup_date, p_return_date, v_name, v_email, v_phone,
    v_message, p_locale, p_extras, p_package_id, round(p_estimated_total, 2),
    CASE WHEN p_estimated_total IS NULL THEN NULL ELSE v_settings.booking_currency END,
    left(nullif(btrim(coalesce(p_source, '')), ''), 500)
  )
  RETURNING id, notify_token INTO v_id, v_token;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token);
EXCEPTION
  WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
END;
$$;
REVOKE ALL ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_widget_request_options(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cs AS (
    SELECT id, widget_vehicle_ids, coalesce(extras_catalog, '[]'::jsonb) AS extras_catalog
    FROM   public.company_settings
    WHERE  id = p_company_id
      AND  widget_public_enabled = true
      AND  booking_requests_enabled = true
      AND  public.company_has_addon(id, 'online_booking')
  ),
  veh AS (
    SELECT v.id
    FROM   public.vehicles v
    JOIN   cs ON v.company_id = cs.id
    WHERE  cs.widget_vehicle_ids IS NULL
       OR  cardinality(cs.widget_vehicle_ids) = 0
       OR  v.id = ANY (cs.widget_vehicle_ids)
  ),
  catalog AS (
    SELECT e->>'id' AS id, e->>'name' AS name, e->'name_i18n' AS name_i18n
    FROM   cs, jsonb_array_elements(CASE WHEN jsonb_typeof(cs.extras_catalog) = 'array' THEN cs.extras_catalog ELSE '[]'::jsonb END) e
    WHERE  coalesce((e->>'active')::boolean, true)
  ),
  off AS (
    SELECT o.charge_id, jsonb_agg(o.vehicle_id) AS vehicles
    FROM   public.booking_charge_overrides o
    JOIN   cs ON o.company_id = cs.id
    WHERE  o.disabled AND o.vehicle_id IN (SELECT id FROM veh)
    GROUP  BY o.charge_id
  )
  SELECT jsonb_build_object(
    'extras', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'catalog_extra_id', c.catalog_extra_id,
               'name', cat.name,
               'name_i18n', cat.name_i18n,
               'max_quantity', c.max_quantity,
               'disabled_for', COALESCE(off.vehicles, '[]'::jsonb))
             ORDER BY c.sort_order, c.created_at)
      FROM   public.booking_charges c
      JOIN   catalog cat ON cat.id = c.catalog_extra_id::text
      LEFT JOIN off ON off.charge_id = c.id
      WHERE  c.company_id = cs.id AND c.kind = 'extra' AND c.active), '[]'::jsonb),
    'packages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', c.id,
               'name_i18n', c.name_i18n,
               'description_i18n', c.description_i18n,
               'disabled_for', COALESCE(off.vehicles, '[]'::jsonb),
               'items', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object('catalog_extra_id', i.catalog_extra_id, 'quantity', i.quantity))
                 FROM public.booking_package_items i WHERE i.package_id = c.id AND i.company_id = cs.id), '[]'::jsonb))
             ORDER BY c.sort_order, c.created_at)
      FROM   public.booking_charges c
      LEFT JOIN off ON off.charge_id = c.id
      WHERE  c.company_id = cs.id AND c.kind = 'package' AND c.active), '[]'::jsonb),
    'held', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('vehicle_id', r.vehicle_id, 'pickup_date', r.pickup_date, 'return_date', r.return_date)
             ORDER BY r.pickup_date)
      FROM   public.booking_requests r
      WHERE  r.company_id = cs.id
        AND  r.vehicle_id IN (SELECT id FROM veh)
        AND  r.return_date >= current_date - 1
        AND  (r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now()))), '[]'::jsonb)
  )
  FROM cs
$$;
REVOKE ALL ON FUNCTION public.get_widget_request_options(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_request_options(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_vehicle_ical(p_token uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH x AS (
    SELECT e.vehicle_id, e.company_id, v.name AS vehicle_name,
           coalesce(nullif(cs.company_timezone, ''), 'UTC') AS tz
    FROM   public.vehicle_ical_exports e
    JOIN   public.vehicles v ON v.id = e.vehicle_id AND v.company_id = e.company_id
    LEFT JOIN public.company_settings cs ON cs.id = e.company_id
    WHERE  e.token = p_token
      AND  public.company_has_addon(e.company_id, 'online_booking')
  ),
  win AS (
    SELECT current_date - 30 AS from_d, current_date + 730 AS to_d
  ),
  ev AS (
    SELECT 'b-' || b.id::text AS uid,
           (b.pickup_at AT TIME ZONE x.tz)::date AS start_date,
           greatest((b.return_at AT TIME ZONE x.tz)::date, (b.pickup_at AT TIME ZONE x.tz)::date + 1) AS end_date,
           'booked' AS kind
    FROM   x JOIN public.bookings b ON b.vehicle_id = x.vehicle_id AND b.company_id = x.company_id
    WHERE  b.status <> 'cancelled' AND coalesce(b.source_type, '') <> 'ical'
    UNION ALL
    SELECT 'r-' || r.id::text, r.pickup_date, r.return_date, 'reserved'
    FROM   x JOIN public.booking_requests r ON r.vehicle_id = x.vehicle_id AND r.company_id = x.company_id
    WHERE  r.booking_id IS NULL
      AND  (r.status = 'confirmed' OR (r.status = 'pending' AND r.expires_at > now()))
    UNION ALL
    SELECT 'k-' || k.id::text,
           (k.start_at AT TIME ZONE x.tz)::date,
           ((k.end_at - interval '1 microsecond') AT TIME ZONE x.tz)::date + 1,
           'unavailable'
    FROM   x JOIN public.vehicle_blocks k ON k.vehicle_id = x.vehicle_id AND k.company_id = x.company_id
    WHERE  coalesce(k.source_type, '') <> 'ical'
  )
  SELECT jsonb_build_object(
    'vehicle_name', x.vehicle_name,
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('uid', ev.uid, 'start_date', ev.start_date, 'end_date', ev.end_date, 'kind', ev.kind)
                       ORDER BY ev.start_date)
      FROM ev, win
      WHERE ev.end_date > win.from_d AND ev.start_date < win.to_d AND ev.end_date > ev.start_date), '[]'::jsonb)
  )
  FROM x
$$;
REVOKE ALL ON FUNCTION public.get_vehicle_ical(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_vehicle_ical(uuid) TO anon, authenticated;

COMMIT;
