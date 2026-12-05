-- Migration 116: extras stock and availability (extras phase 4)
--
-- What it adds:
-- 1. extras: stock settings. Counted items: stock_quantity (empty = unlimited). Tracked items:
--    one row per unit in extra_units (no units = unlimited). Per extra: turnaround after return
--    (minutes, 0 allowed), units reserved for packages only, booking windows in days before
--    pickup for standalone and package bookings (empty = no limit; guests only, staff are never
--    blocked by a window).
-- 2. extra_units: tracked units (label, serial, available / blocked with a reason).
-- 3. equipment_holds: what a booking or a pending request holds, from pickup to return plus
--    turnaround. Tracked items hold one row per unit; the database refuses two holds on the same
--    unit with overlapping periods (exclusion constraint). Counted items hold one row with a
--    quantity, checked against stock under a per-company lock.
-- 4. Demand per extra = the larger of what was picked and what the package covers (package part
--    quantity × passengers where per passenger; parts left out don't count). The package-covered
--    part counts as "package", the rest as "standalone" (quota and windows).
-- 5. submit_booking_request holds the equipment with the request (48 hours, like the dates) and
--    refuses with 'equipment_unavailable' when it isn't free. A package is all or nothing.
-- 6. check_widget_equipment (anon): for the widget's current selection, which picked extras are
--    unavailable, which extras can't take one more and which packages are unavailable. Booleans
--    only: no stock numbers, no units.
-- 7. Staff: reserve_booking_equipment (from the booking page / on confirm; managers or staff with
--    the price permission can override quota and counted stock with a reason) and
--    swap_equipment_unit. Holds follow a booking's date changes; cancelled bookings and ended
--    requests stop holding.
--
-- Access: staff read their own company's stock, units and holds (RLS); managers edit stock and
-- units; holds are written only by the functions below. anon gets nothing but booleans.
-- No service-role key.
-- Rollback: supabase/rollback/116_rollback.sql

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

-- ── 1. Stock settings on extras ──────────────────────────────────────────────

ALTER TABLE public.extras
  ADD COLUMN stock_quantity         integer CHECK (stock_quantity IS NULL OR stock_quantity BETWEEN 0 AND 99999),
  ADD COLUMN turnaround_minutes     integer NOT NULL DEFAULT 0 CHECK (turnaround_minutes BETWEEN 0 AND 43200),
  ADD COLUMN package_reserved       integer NOT NULL DEFAULT 0 CHECK (package_reserved BETWEEN 0 AND 99999),
  ADD COLUMN standalone_window_days integer CHECK (standalone_window_days IS NULL OR standalone_window_days BETWEEN 0 AND 730),
  ADD COLUMN package_window_days    integer CHECK (package_window_days IS NULL OR package_window_days BETWEEN 0 AND 730);

-- ── 2. Tracked units ─────────────────────────────────────────────────────────

CREATE TABLE public.extra_units (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid        NOT NULL,
  extra_id     text        NOT NULL,
  label        text        NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 100),
  serial       text        CHECK (serial IS NULL OR char_length(serial) <= 100),
  status       text        NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'blocked')),
  block_reason text        CHECK (block_reason IS NULL OR char_length(block_reason) BETWEEN 3 AND 500),
  sort_order   integer     NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, extra_id) REFERENCES public.extras(company_id, id) ON DELETE CASCADE,
  CHECK ((status = 'blocked') = (block_reason IS NOT NULL))
);
CREATE INDEX extra_units_extra ON public.extra_units (company_id, extra_id);

ALTER TABLE public.extra_units ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.extra_units FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.extra_units TO authenticated;
CREATE POLICY extra_units_staff_select ON public.extra_units
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());
CREATE POLICY extra_units_manager_insert ON public.extra_units
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
CREATE POLICY extra_units_manager_update ON public.extra_units
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());
CREATE POLICY extra_units_manager_delete ON public.extra_units
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- ── 3. Holds ─────────────────────────────────────────────────────────────────

CREATE TABLE public.equipment_holds (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid        NOT NULL,
  extra_id        text        NOT NULL,
  booking_id      uuid        REFERENCES public.bookings(id) ON DELETE CASCADE,
  request_id      uuid        REFERENCES public.booking_requests(id) ON DELETE CASCADE,
  unit_id         uuid        REFERENCES public.extra_units(id),   -- a unit with holds can't be deleted (block it instead)
  quantity        integer     NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 9999),
  source          text        NOT NULL CHECK (source IN ('package', 'standalone')),
  period          tstzrange   NOT NULL CHECK (NOT isempty(period)),
  override_reason text        CHECK (override_reason IS NULL OR char_length(override_reason) BETWEEN 5 AND 500),
  override_by     uuid        REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, extra_id) REFERENCES public.extras(company_id, id) ON DELETE CASCADE,
  CHECK ((booking_id IS NULL) <> (request_id IS NULL)),
  CHECK (unit_id IS NULL OR quantity = 1),
  CONSTRAINT equipment_holds_no_unit_overlap EXCLUDE USING gist (unit_id WITH =, period WITH &&) WHERE (unit_id IS NOT NULL)
);
CREATE INDEX equipment_holds_extra ON public.equipment_holds USING gist (company_id, extra_id, period);
CREATE INDEX equipment_holds_booking ON public.equipment_holds (booking_id) WHERE booking_id IS NOT NULL;
CREATE INDEX equipment_holds_request ON public.equipment_holds (request_id) WHERE request_id IS NOT NULL;

ALTER TABLE public.equipment_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.equipment_holds FROM anon, authenticated;
GRANT SELECT ON public.equipment_holds TO authenticated;
CREATE POLICY equipment_holds_staff_select ON public.equipment_holds
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 4. Internal helpers (not callable by anyone but the functions below) ─────

-- Holds that no longer count: requests that ended (declined / expired / confirmed into a booking
-- that was later cancelled) and cancelled bookings.
CREATE FUNCTION public.equipment_cleanup(p_company uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.equipment_holds h
   USING public.booking_requests r
   WHERE h.company_id = p_company AND h.request_id = r.id
     AND (r.status NOT IN ('pending', 'confirmed')
          OR (r.status = 'pending' AND r.expires_at <= now())
          OR (r.status = 'confirmed' AND EXISTS (
                SELECT 1 FROM public.bookings b
                 WHERE b.company_id = p_company AND b.status = 'cancelled'
                   AND b.staff_metadata -> 'booking_request' ->> 'request_id' = r.id::text)));
  DELETE FROM public.equipment_holds h
   USING public.bookings b
   WHERE h.company_id = p_company AND h.booking_id = b.id AND b.status = 'cancelled';
$$;
REVOKE ALL ON FUNCTION public.equipment_cleanup(uuid) FROM PUBLIC, anon, authenticated;

-- Demand per extra: {extra_id: {package: n, standalone: m}}.
CREATE FUNCTION public.equipment_demand(p_company uuid, p_extras jsonb, p_package_id uuid, p_skip jsonb, p_guests integer, p_units integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH pk AS (
    SELECT i.catalog_extra_id AS id,
           sum(i.quantity * CASE WHEN i.per_person THEN greatest(1, coalesce(p_guests, 0)) ELSE 1 END)::integer AS n
      FROM public.booking_package_items i
     WHERE p_package_id IS NOT NULL AND i.package_id = p_package_id AND i.company_id = p_company
       AND NOT (
         jsonb_typeof(coalesce(p_skip, '[]'::jsonb)) = 'array'
         AND i.catalog_extra_id IN (SELECT jsonb_array_elements_text(coalesce(p_skip, '[]'::jsonb)))
         AND (i.optional OR (i.included_units IS NOT NULL AND i.included_units < coalesce(p_units, 0))))
     GROUP BY i.catalog_extra_id
  ),
  ex AS (
    SELECT e.key AS id, least(9999, greatest(0, floor((e.value #>> '{}')::numeric)))::integer AS n
      FROM jsonb_each(CASE WHEN jsonb_typeof(p_extras) = 'object' THEN p_extras ELSE '{}'::jsonb END) e
     WHERE jsonb_typeof(e.value) = 'number'
  ),
  ids AS (SELECT id FROM pk UNION SELECT id FROM ex)
  SELECT coalesce(jsonb_object_agg(ids.id, jsonb_build_object(
           'package', coalesce(pk.n, 0),
           'standalone', greatest(0, coalesce(ex.n, 0) - coalesce(pk.n, 0)))), '{}'::jsonb)
    FROM ids LEFT JOIN pk USING (id) LEFT JOIN ex USING (id)
   WHERE coalesce(pk.n, 0) > 0 OR coalesce(ex.n, 0) > 0
$$;
REVOKE ALL ON FUNCTION public.equipment_demand(uuid, jsonb, uuid, jsonb, integer, integer) FROM PUBLIC, anon, authenticated;

-- Stock and use of one extra over a period (the period gets the extra's turnaround). Holds that
-- no longer count (see equipment_cleanup) and holds on blocked units are ignored.
CREATE FUNCTION public.equipment_usage(p_company uuid, p_extra text, p_start timestamptz, p_end timestamptz)
RETURNS TABLE (limited boolean, item_type text, stock integer, used integer, used_package integer, reserved integer,
               standalone_window integer, package_window integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    CASE WHEN x.item_type = 'tracked' THEN EXISTS (SELECT 1 FROM public.extra_units u WHERE u.company_id = p_company AND u.extra_id = x.id)
         WHEN x.item_type = 'counted' THEN x.stock_quantity IS NOT NULL
         ELSE false END,
    x.item_type,
    CASE WHEN x.item_type = 'tracked'
         THEN (SELECT count(*)::integer FROM public.extra_units u WHERE u.company_id = p_company AND u.extra_id = x.id AND u.status = 'available')
         ELSE coalesce(x.stock_quantity, 0) END,
    coalesce(h.used, 0), coalesce(h.used_package, 0), x.package_reserved,
    x.standalone_window_days, x.package_window_days
  FROM public.extras x
  LEFT JOIN LATERAL (
    SELECT sum(eh.quantity)::integer AS used,
           (sum(eh.quantity) FILTER (WHERE eh.source = 'package'))::integer AS used_package
      FROM public.equipment_holds eh
      LEFT JOIN public.booking_requests r ON r.id = eh.request_id
      LEFT JOIN public.bookings b ON b.id = eh.booking_id
     WHERE eh.company_id = p_company AND eh.extra_id = x.id
       AND eh.period && tstzrange(p_start, p_end + make_interval(mins => x.turnaround_minutes), '[)')
       AND (eh.unit_id IS NULL OR EXISTS (SELECT 1 FROM public.extra_units u WHERE u.id = eh.unit_id AND u.status = 'available'))
       AND (eh.booking_id IS NULL OR b.status <> 'cancelled')
       AND (eh.request_id IS NULL OR (r.status = 'pending' AND r.expires_at > now())
            OR (r.status = 'confirmed' AND NOT EXISTS (
                  SELECT 1 FROM public.bookings cb
                   WHERE cb.company_id = p_company AND cb.status = 'cancelled'
                     AND cb.staff_metadata -> 'booking_request' ->> 'request_id' = r.id::text)))
  ) h ON true
  WHERE x.company_id = p_company AND x.id = p_extra
$$;
REVOKE ALL ON FUNCTION public.equipment_usage(uuid, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

-- Holds the demand for one owner (a booking or a request), replacing what it held before (the
-- same units are kept where possible). p_release_request: a request whose holds move to this
-- booking. Guests (p_staff = false) are bound by the booking windows. An override (staff, with a
-- reason) ignores the package quota and counted stock; tracked units always need a free unit.
-- Returns {ok: true} or {ok: false, unavailable: [{extra_id, reason}]}; on failure nothing changes.
CREATE FUNCTION public.equipment_reserve(
  p_company uuid, p_booking uuid, p_request uuid, p_demand jsonb,
  p_start timestamptz, p_end timestamptz, p_staff boolean, p_override text, p_release_request uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tz      text;
  v_today   date;
  v_pickup  date;
  v_prev    uuid[];
  v_bad     jsonb := '[]'::jsonb;
  v_staffid uuid;
  r         record;
  u         record;
  v_free_pkg integer;
  v_free_sa  integer;
  v_units   uuid[];
  v_period  tstzrange;
BEGIN
  IF p_start IS NULL OR p_end IS NULL OR p_end <= p_start THEN
    RETURN jsonb_build_object('ok', false, 'unavailable', '[]'::jsonb, 'error', 'invalid_dates');
  END IF;
  -- One reservation at a time per company.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_company::text, 116));

  SELECT coalesce(nullif(cs.company_timezone, ''), 'UTC') INTO v_tz FROM public.company_settings cs WHERE cs.id = p_company;
  BEGIN
    v_today  := (now() AT TIME ZONE coalesce(v_tz, 'UTC'))::date;
    v_pickup := (p_start AT TIME ZONE coalesce(v_tz, 'UTC'))::date;
  EXCEPTION WHEN others THEN
    v_today  := (now() AT TIME ZONE 'UTC')::date;
    v_pickup := (p_start AT TIME ZONE 'UTC')::date;
  END;
  IF p_override IS NOT NULL THEN
    SELECT sp.profile_id INTO v_staffid FROM public.staff_profiles sp
     WHERE sp.auth_user_id = auth.uid() AND sp.company_id = p_company LIMIT 1;
  END IF;

  BEGIN
    PERFORM public.equipment_cleanup(p_company);

    SELECT coalesce(array_agg(h.unit_id) FILTER (WHERE h.unit_id IS NOT NULL), '{}') INTO v_prev
      FROM public.equipment_holds h
     WHERE h.company_id = p_company
       AND (h.booking_id = p_booking OR h.request_id = p_request OR h.request_id = p_release_request);
    DELETE FROM public.equipment_holds h
     WHERE h.company_id = p_company
       AND (h.booking_id = p_booking OR h.request_id = p_request OR h.request_id = p_release_request);

    FOR r IN
      SELECT d.key AS extra_id, x.turnaround_minutes,
             greatest(0, coalesce((d.value ->> 'package')::integer, 0))    AS pkg,
             greatest(0, coalesce((d.value ->> 'standalone')::integer, 0)) AS sa
        FROM jsonb_each(CASE WHEN jsonb_typeof(p_demand) = 'object' THEN p_demand ELSE '{}'::jsonb END) d
        JOIN public.extras x ON x.company_id = p_company AND x.id = d.key
       WHERE x.item_type IN ('tracked', 'counted')
       ORDER BY d.key
    LOOP
      CONTINUE WHEN r.pkg + r.sa = 0;
      SELECT * INTO u FROM public.equipment_usage(p_company, r.extra_id, p_start, p_end);
      CONTINUE WHEN NOT u.limited;

      IF NOT p_staff AND (
           (r.sa > 0 AND u.standalone_window IS NOT NULL AND v_pickup - v_today > u.standalone_window)
        OR (r.pkg > 0 AND u.package_window IS NOT NULL AND v_pickup - v_today > u.package_window)) THEN
        v_bad := v_bad || jsonb_build_array(jsonb_build_object('extra_id', r.extra_id, 'reason', 'window'));
        CONTINUE;
      END IF;

      v_free_pkg := u.stock - u.used;
      -- Standalone may not use units kept for packages (the reserved number, or what packages use).
      v_free_sa := CASE WHEN p_override IS NOT NULL THEN v_free_pkg - r.pkg
                        ELSE u.stock - (u.used - u.used_package) - greatest(u.reserved, u.used_package + r.pkg) END;
      IF NOT (u.item_type = 'counted' AND p_override IS NOT NULL) AND (r.pkg > v_free_pkg OR r.sa > v_free_sa) THEN
        v_bad := v_bad || jsonb_build_array(jsonb_build_object('extra_id', r.extra_id,
                   'reason', CASE WHEN r.pkg + r.sa <= v_free_pkg THEN 'reserved_for_packages' ELSE 'no_stock' END));
        CONTINUE;
      END IF;

      v_period := tstzrange(p_start, p_end + make_interval(mins => r.turnaround_minutes), '[)');
      IF u.item_type = 'counted' THEN
        INSERT INTO public.equipment_holds (company_id, extra_id, booking_id, request_id, quantity, source, period, override_reason, override_by)
        SELECT p_company, r.extra_id, p_booking, p_request, q.n, q.src, v_period, p_override, v_staffid
          FROM (VALUES (r.pkg, 'package'), (r.sa, 'standalone')) AS q(n, src)
         WHERE q.n > 0;
      ELSE
        SELECT array_agg(f.id) INTO v_units FROM (
          SELECT eu.id FROM public.extra_units eu
           WHERE eu.company_id = p_company AND eu.extra_id = r.extra_id AND eu.status = 'available'
             AND NOT EXISTS (SELECT 1 FROM public.equipment_holds eh WHERE eh.unit_id = eu.id AND eh.period && v_period)
           ORDER BY (eu.id = ANY (v_prev)) DESC, eu.sort_order, eu.label, eu.id
           LIMIT r.pkg + r.sa) f;
        IF coalesce(cardinality(v_units), 0) < r.pkg + r.sa THEN
          v_bad := v_bad || jsonb_build_array(jsonb_build_object('extra_id', r.extra_id, 'reason', 'no_stock'));
          CONTINUE;
        END IF;
        INSERT INTO public.equipment_holds (company_id, extra_id, booking_id, request_id, unit_id, quantity, source, period, override_reason, override_by)
        SELECT p_company, r.extra_id, p_booking, p_request, v_units[i], 1,
               CASE WHEN i <= r.pkg THEN 'package' ELSE 'standalone' END, v_period, p_override, v_staffid
          FROM generate_subscripts(v_units, 1) AS i;
      END IF;
    END LOOP;

    IF jsonb_array_length(v_bad) > 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'CFEQ1', MESSAGE = v_bad::text;
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'CFEQ1' THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', SQLERRM::jsonb);
    WHEN exclusion_violation THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', '[]'::jsonb, 'error', 'conflict');
  END;
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.equipment_reserve(uuid, uuid, uuid, jsonb, timestamptz, timestamptz, boolean, text, uuid) FROM PUBLIC, anon, authenticated;

-- A request's pickup and return times: its dates at the company's default times (like
-- confirm_booking_request, migration 099).
CREATE FUNCTION public.equipment_request_period(p_company uuid, p_pickup date, p_return date, OUT p_start timestamptz, OUT p_end timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v record;
  v_tz text;
BEGIN
  SELECT cs.company_timezone, cs.pickup_time, cs.dropoff_time INTO v FROM public.company_settings cs WHERE cs.id = p_company;
  v_tz := coalesce(nullif(v.company_timezone, ''), 'UTC');
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN others THEN
    v_tz := 'UTC';
  END;
  p_start := (p_pickup + coalesce(v.pickup_time::time, time '15:00')) AT TIME ZONE v_tz;
  p_end   := (p_return + coalesce(v.dropoff_time::time, time '10:00')) AT TIME ZONE v_tz;
  IF p_end <= p_start THEN
    p_end := p_start + interval '1 hour';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.equipment_request_period(uuid, date, date) FROM PUBLIC, anon, authenticated;

-- Rental units (nights, or days when the company prices per day) for package-part rules.
CREATE FUNCTION public.equipment_units(p_company uuid, p_pickup date, p_return date)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (p_return - p_pickup) + CASE WHEN cs.booking_price_unit = 'day' THEN 1 ELSE 0 END
    FROM public.company_settings cs WHERE cs.id = p_company
$$;
REVOKE ALL ON FUNCTION public.equipment_units(uuid, date, date) FROM PUBLIC, anon, authenticated;

-- ── 5. Guests: check the widget selection (booleans only) ────────────────────

CREATE FUNCTION public.check_widget_equipment(
  p_company_id uuid, p_pickup_date date, p_return_date date,
  p_extras jsonb DEFAULT '{}'::jsonb, p_package_id uuid DEFAULT NULL, p_package_skip jsonb DEFAULT '[]'::jsonb,
  p_adults integer DEFAULT NULL, p_children integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start   timestamptz;
  v_end     timestamptz;
  v_tz      text;
  v_today   date;
  v_units   integer;
  v_guests  integer := coalesce(p_adults, 0) + coalesce(p_children, 0);
  v_demand  jsonb;
  v_bad     jsonb := '[]'::jsonb;
  v_full    jsonb := '[]'::jsonb;
  v_pkgs    jsonb := '[]'::jsonb;
  v_pdemand jsonb;
  v_skip    jsonb;
  x         record;
  u         record;
  d         record;
  v_pkg     integer;
  v_sa      integer;
  v_fail    boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_settings cs
                  WHERE cs.id = p_company_id AND cs.widget_public_enabled AND cs.booking_requests_enabled
                    AND public.company_has_addon(cs.id, 'online_booking')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  IF p_pickup_date IS NULL OR p_return_date IS NULL OR p_return_date <= p_pickup_date OR p_return_date - p_pickup_date > 365
     OR p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 2000
     OR p_package_skip IS NULL OR jsonb_typeof(p_package_skip) <> 'array' OR char_length(p_package_skip::text) > 2000
     OR v_guests > 198 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  SELECT * INTO v_start, v_end FROM public.equipment_request_period(p_company_id, p_pickup_date, p_return_date);
  SELECT coalesce(nullif(cs.company_timezone, ''), 'UTC') INTO v_tz FROM public.company_settings cs WHERE cs.id = p_company_id;
  BEGIN
    v_today := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN others THEN
    v_today := (now() AT TIME ZONE 'UTC')::date;
  END;
  v_units  := public.equipment_units(p_company_id, p_pickup_date, p_return_date);
  v_demand := public.equipment_demand(p_company_id, p_extras, p_package_id, p_package_skip, v_guests, v_units);

  -- Every limited extra: is the picked amount free, and can one more be added?
  FOR x IN SELECT e.id FROM public.extras e WHERE e.company_id = p_company_id AND e.active AND e.item_type IN ('tracked', 'counted') LOOP
    SELECT * INTO u FROM public.equipment_usage(p_company_id, x.id, v_start, v_end);
    CONTINUE WHEN NOT u.limited;
    v_pkg := coalesce((v_demand -> x.id ->> 'package')::integer, 0);
    v_sa  := coalesce((v_demand -> x.id ->> 'standalone')::integer, 0);
    v_fail := (v_sa > 0 AND u.standalone_window IS NOT NULL AND p_pickup_date - v_today > u.standalone_window)
           OR (v_pkg > 0 AND u.package_window IS NOT NULL AND p_pickup_date - v_today > u.package_window)
           OR v_pkg > u.stock - u.used
           OR v_sa > u.stock - (u.used - u.used_package) - greatest(u.reserved, u.used_package + v_pkg);
    IF v_fail AND v_pkg + v_sa > 0 THEN
      v_bad := v_bad || to_jsonb(x.id);
    END IF;
    IF (u.standalone_window IS NOT NULL AND p_pickup_date - v_today > u.standalone_window)
       OR v_sa + 1 > u.stock - (u.used - u.used_package) - greatest(u.reserved, u.used_package + v_pkg) THEN
      v_full := v_full || to_jsonb(x.id);
    END IF;
  END LOOP;

  -- Packages: free when every part that can't be left out is free (all or nothing).
  FOR x IN SELECT c.id FROM public.booking_charges c WHERE c.company_id = p_company_id AND c.kind = 'package' AND c.active LOOP
    SELECT coalesce(jsonb_agg(i.catalog_extra_id), '[]'::jsonb) INTO v_skip
      FROM public.booking_package_items i WHERE i.package_id = x.id AND i.company_id = p_company_id;
    v_pdemand := public.equipment_demand(p_company_id, '{}'::jsonb, x.id, v_skip, v_guests, v_units);
    v_fail := false;
    FOR d IN SELECT key, (value ->> 'package')::integer AS n FROM jsonb_each(v_pdemand) LOOP
      SELECT * INTO u FROM public.equipment_usage(p_company_id, d.key, v_start, v_end);
      IF u.limited AND ((u.package_window IS NOT NULL AND p_pickup_date - v_today > u.package_window) OR d.n > u.stock - u.used) THEN
        v_fail := true;
      END IF;
    END LOOP;
    IF v_fail THEN
      v_pkgs := v_pkgs || to_jsonb(x.id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'unavailable', v_bad, 'extras_full', v_full, 'packages_unavailable', v_pkgs);
END $$;
REVOKE ALL ON FUNCTION public.check_widget_equipment(uuid, date, date, jsonb, uuid, jsonb, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_widget_equipment(uuid, date, date, jsonb, uuid, jsonb, integer, integer) TO anon, authenticated;

-- ── 6. Staff: reserve a booking's equipment, swap a unit ─────────────────────

CREATE FUNCTION public.reserve_booking_equipment(
  p_booking_id uuid, p_extras jsonb, p_package_id uuid, p_package_skip jsonb,
  p_adults integer, p_children integer, p_override_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company  uuid := public.current_staff_company_id();
  v_override text := nullif(btrim(coalesce(p_override_reason, '')), '');
  b          record;
  v_tz       text;
  v_units    integer;
  v_request  uuid;
BEGIN
  IF v_company IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  SELECT bk.id, bk.pickup_at, bk.return_at, bk.status, bk.staff_metadata INTO b
    FROM public.bookings bk WHERE bk.id = p_booking_id AND bk.company_id = v_company;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF b.pickup_at IS NULL OR b.return_at IS NULL OR b.return_at <= b.pickup_at THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_dates');
  END IF;
  IF p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 4000
     OR p_package_skip IS NULL OR jsonb_typeof(p_package_skip) <> 'array' OR char_length(p_package_skip::text) > 2000
     OR coalesce(p_adults, 0) + coalesce(p_children, 0) > 198 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF v_override IS NOT NULL THEN
    IF NOT public.current_staff_can_override_prices() THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
    END IF;
    IF char_length(v_override) NOT BETWEEN 5 AND 500 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
    END IF;
  END IF;

  SELECT coalesce(nullif(cs.company_timezone, ''), 'UTC') INTO v_tz FROM public.company_settings cs WHERE cs.id = v_company;
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN others THEN
    v_tz := 'UTC';
  END;
  v_units := public.equipment_units(v_company, (b.pickup_at AT TIME ZONE v_tz)::date,
                                    greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1));
  BEGIN
    v_request := (b.staff_metadata -> 'booking_request' ->> 'request_id')::uuid;
  EXCEPTION WHEN others THEN
    v_request := NULL;
  END;

  RETURN public.equipment_reserve(
    v_company, b.id, NULL,
    public.equipment_demand(v_company, p_extras, p_package_id, p_package_skip,
                            coalesce(p_adults, 0) + coalesce(p_children, 0), v_units),
    b.pickup_at, b.return_at, true, v_override, v_request);
END $$;
REVOKE ALL ON FUNCTION public.reserve_booking_equipment(uuid, jsonb, uuid, jsonb, integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reserve_booking_equipment(uuid, jsonb, uuid, jsonb, integer, integer, text) TO authenticated;

CREATE FUNCTION public.swap_equipment_unit(p_hold_id uuid, p_unit_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  h record;
BEGIN
  IF v_company IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  SELECT eh.id, eh.extra_id, eh.unit_id INTO h FROM public.equipment_holds eh
   WHERE eh.id = p_hold_id AND eh.company_id = v_company AND eh.booking_id IS NOT NULL;
  IF NOT FOUND OR h.unit_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.extra_units u
                  WHERE u.id = p_unit_id AND u.company_id = v_company AND u.extra_id = h.extra_id AND u.status = 'available') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_unit');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text, 116));
  BEGIN
    UPDATE public.equipment_holds SET unit_id = p_unit_id WHERE id = h.id;
  EXCEPTION WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unit_taken');
  END;
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.swap_equipment_unit(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.swap_equipment_unit(uuid, uuid) TO authenticated;

-- Holds follow a booking's new dates. A unit that is taken on the new dates is released (the
-- booking page then shows it as not reserved).
CREATE FUNCTION public.equipment_holds_follow_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  h record;
BEGIN
  IF NEW.pickup_at IS NULL OR NEW.return_at IS NULL OR NEW.return_at <= NEW.pickup_at THEN
    DELETE FROM public.equipment_holds WHERE booking_id = NEW.id;
    RETURN NULL;
  END IF;
  FOR h IN SELECT eh.id, x.turnaround_minutes FROM public.equipment_holds eh
             JOIN public.extras x ON x.company_id = eh.company_id AND x.id = eh.extra_id
            WHERE eh.booking_id = NEW.id LOOP
    BEGIN
      UPDATE public.equipment_holds
         SET period = tstzrange(NEW.pickup_at, NEW.return_at + make_interval(mins => h.turnaround_minutes), '[)')
       WHERE id = h.id;
    EXCEPTION WHEN exclusion_violation THEN
      DELETE FROM public.equipment_holds WHERE id = h.id;
    END;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.equipment_holds_follow_booking() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER equipment_holds_follow_booking
  AFTER UPDATE OF pickup_at, return_at ON public.bookings
  FOR EACH ROW
  WHEN (OLD.pickup_at IS DISTINCT FROM NEW.pickup_at OR OLD.return_at IS DISTINCT FROM NEW.return_at)
  EXECUTE FUNCTION public.equipment_holds_follow_booking();

-- ── 7. Guests' requests hold their equipment (112 + equipment) ───────────────
-- Same signature as 112, so CREATE OR REPLACE keeps the grants. Changes from 112 are marked 116.

CREATE OR REPLACE FUNCTION public.submit_booking_request(
  p_company_id        uuid,
  p_vehicle_id        uuid,
  p_pickup_date       date,
  p_return_date       date,
  p_guest_name        text,
  p_guest_email       text,
  p_guest_phone       text  DEFAULT NULL,
  p_message           text  DEFAULT NULL,
  p_locale            text  DEFAULT 'en',
  p_extras            jsonb DEFAULT '{}'::jsonb,
  p_package_id        uuid  DEFAULT NULL,
  p_estimated_total   numeric DEFAULT NULL,
  p_source            text  DEFAULT NULL,
  p_terms_document_id uuid  DEFAULT NULL,
  p_ip                text  DEFAULT NULL,
  p_user_agent        text  DEFAULT NULL,
  p_adults            integer DEFAULT NULL,
  p_children          integer DEFAULT NULL,
  p_package_skip      jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings record;
  v_terms    record;
  v_terms_id uuid;
  v_tz       text;
  v_today    date;
  v_seats    smallint;
  v_email    text := lower(btrim(coalesce(p_guest_email, '')));
  v_name     text := btrim(coalesce(p_guest_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_guest_phone, '')), '');
  v_message  text := nullif(btrim(coalesce(p_message, '')), '');
  v_skip     jsonb := coalesce(p_package_skip, '[]'::jsonb);
  v_id       uuid;
  v_token    uuid;
  v_eq       jsonb;            -- 116
  v_unavail  jsonb := '[]'::jsonb; -- 116
  v_start    timestamptz;      -- 116
  v_end      timestamptz;      -- 116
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

  SELECT v.seats INTO v_seats
    FROM public.vehicles v
   WHERE v.id = p_vehicle_id AND v.company_id = p_company_id
     AND (v_settings.widget_vehicle_ids IS NULL
          OR cardinality(v_settings.widget_vehicle_ids) = 0
          OR v.id = ANY (v_settings.widget_vehicle_ids));
  IF NOT FOUND THEN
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

  -- Package choices must be a JSON array (checked first: the array functions below fail on anything else).
  IF jsonb_typeof(v_skip) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF char_length(v_name) NOT BETWEEN 1 AND 200
     OR char_length(v_email) > 254 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR char_length(coalesce(v_phone, '')) > 50
     OR char_length(coalesce(v_message, '')) > 2000
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 2000
     OR (p_estimated_total IS NOT NULL AND (p_estimated_total < 0 OR p_estimated_total > 99999999))
     -- Guests (112): adults 1–99, children 0–99 and only with adults.
     OR (p_adults IS NOT NULL AND p_adults NOT BETWEEN 1 AND 99)
     OR (p_children IS NOT NULL AND (p_children NOT BETWEEN 0 AND 99 OR p_adults IS NULL))
     -- Package choices (112): a short list of catalogue ids, only with a package.
     OR jsonb_array_length(v_skip) > 30 OR char_length(v_skip::text) > 2000
     OR (jsonb_array_length(v_skip) > 0 AND p_package_id IS NULL)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_skip) s WHERE jsonb_typeof(s) <> 'string')
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF p_adults IS NOT NULL AND v_seats IS NOT NULL AND p_adults + coalesce(p_children, 0) > v_seats THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_guests');
  END IF;

  IF p_package_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.booking_charges c
     WHERE c.id = p_package_id AND c.company_id = p_company_id AND c.kind = 'package' AND c.active
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- Terms (105): once the company has published terms, the request must accept a current version.
  IF EXISTS (SELECT 1 FROM public.legal_documents d
              WHERE d.company_id = p_company_id AND d.kind = 'terms' AND d.retired_at IS NULL) THEN
    IF p_terms_document_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_required');
    END IF;
    SELECT d.id, d.sha256, d.version, d.locale, d.title, d.storage_path
      INTO v_terms
      FROM public.legal_documents d
     WHERE d.id = p_terms_document_id AND d.company_id = p_company_id
       AND d.kind = 'terms' AND d.retired_at IS NULL;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_outdated');
    END IF;
    v_terms_id := v_terms.id;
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
    message, locale, extras, package_id, estimated_total, currency, source,
    adults, children, package_skip
  ) VALUES (
    p_company_id, p_vehicle_id, p_pickup_date, p_return_date, v_name, v_email, v_phone,
    v_message, p_locale, p_extras, p_package_id, round(p_estimated_total, 2),
    CASE WHEN p_estimated_total IS NULL THEN NULL ELSE v_settings.booking_currency END,
    left(nullif(btrim(coalesce(p_source, '')), ''), 500),
    p_adults, CASE WHEN p_adults IS NULL THEN NULL ELSE coalesce(p_children, 0) END, v_skip
  )
  RETURNING id, notify_token INTO v_id, v_token;

  -- 116: the request holds its equipment (all or nothing); if any of it isn't free, nothing is saved.
  SELECT * INTO v_start, v_end FROM public.equipment_request_period(p_company_id, p_pickup_date, p_return_date);
  v_eq := public.equipment_reserve(
    p_company_id, NULL, v_id,
    public.equipment_demand(p_company_id, p_extras, p_package_id, v_skip,
                            coalesce(p_adults, 0) + coalesce(p_children, 0),
                            public.equipment_units(p_company_id, p_pickup_date, p_return_date)),
    v_start, v_end, false, NULL);
  IF NOT coalesce((v_eq ->> 'ok')::boolean, false) THEN
    v_unavail := coalesce(v_eq -> 'unavailable', '[]'::jsonb);
    RAISE EXCEPTION USING ERRCODE = 'CFEQ2', MESSAGE = 'equipment_unavailable';
  END IF;

  IF v_terms_id IS NOT NULL THEN
    INSERT INTO public.terms_acceptances (
      company_id, booking_request_id, legal_document_id, document_sha256,
      guest_email, guest_name, locale, ip, user_agent
    ) VALUES (
      p_company_id, v_id, v_terms.id, v_terms.sha256, v_email, v_name, p_locale,
      left(nullif(btrim(coalesce(p_ip, '')), ''), 100),
      left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500)
    );
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token,
      'terms', jsonb_build_object('id', v_terms.id, 'version', v_terms.version, 'locale', v_terms.locale,
                                  'title', v_terms.title, 'storage_path', v_terms.storage_path));
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token);
EXCEPTION
  WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  WHEN SQLSTATE 'CFEQ2' THEN  -- 116
    RETURN jsonb_build_object('ok', false, 'error', 'equipment_unavailable', 'unavailable', v_unavail);
END;
$$;
REVOKE ALL ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text, integer, integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text, integer, integer, jsonb) TO anon, authenticated;

COMMIT;
