-- 194: locations — pickup sites, one-way prices, a home site per van (Kevin 2026-12-16).
--
-- 1. company_locations: the company's pickup sites (name, address, map link, and optional own
--    pickup / return times; empty = the company's times). Staff read, managers write (RLS).
-- 2. company_location_fees: the one-way price for each from → to pair of sites. A pair without a
--    row = one-way between those sites is not offered.
-- 3. vehicles.home_location_id: where the van is (NULL = all sites). The widget offers only the vans
--    at the chosen pickup site.
-- 4. booking_requests / bookings: pickup_location_id, return_location_id, one_way_fee. A trigger
--    keeps every site inside the row's own company.
-- 5. get_widget_locations(company): sites, pairs and van home sites for the widget (anon), only when
--    the company has 2 or more active sites. Fees only when the widget shows prices.
-- 6. set_request_locations(request, token, pickup, return): the widget API stores the chosen sites
--    on a just-sent request (same pattern as set_request_company, 188); checks the sites, the van's
--    home site and the pair again, and stores the pair's fee.
-- 7. When a request becomes a booking (staff approval or instant booking), a trigger copies the sites
--    and fee to the booking and uses the site's own pickup / return time when it has one.
-- 8. get_guest_trip_info sends 'locations' (pickup and return site) for the guest page.
-- Companies with one site see no change. No service-role key. Rollback: supabase/rollback/194_rollback.sql

BEGIN;

-- ── 1. company_locations ─────────────────────────────────────────────────────
CREATE TABLE public.company_locations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  address     text CHECK (address IS NULL OR char_length(address) <= 300),
  map_link    text CHECK (map_link IS NULL OR (char_length(map_link) <= 500 AND map_link ~* '^https?://')),
  pickup_time time,
  return_time time,
  sort_order  smallint NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 999),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT company_locations_id_company UNIQUE (id, company_id)
);
CREATE UNIQUE INDEX company_locations_name_uq ON public.company_locations (company_id, lower(btrim(name)));
CREATE INDEX company_locations_company_idx ON public.company_locations (company_id);

ALTER TABLE public.company_locations ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_locations_staff_select ON public.company_locations
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY company_locations_manager_insert ON public.company_locations
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY company_locations_manager_update ON public.company_locations
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY company_locations_manager_delete ON public.company_locations
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_locations TO authenticated;
REVOKE ALL ON public.company_locations FROM anon;

-- ── 2. company_location_fees (one-way price per pair) ────────────────────────
CREATE TABLE public.company_location_fees (
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  from_location_id uuid NOT NULL,
  to_location_id   uuid NOT NULL,
  fee              numeric(10,2) NOT NULL CHECK (fee >= 0 AND fee <= 100000),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_location_id, to_location_id),
  CONSTRAINT company_location_fees_pair CHECK (from_location_id <> to_location_id),
  CONSTRAINT company_location_fees_from FOREIGN KEY (from_location_id, company_id)
    REFERENCES public.company_locations (id, company_id) ON DELETE CASCADE,
  CONSTRAINT company_location_fees_to FOREIGN KEY (to_location_id, company_id)
    REFERENCES public.company_locations (id, company_id) ON DELETE CASCADE
);
CREATE INDEX company_location_fees_company_idx ON public.company_location_fees (company_id);

ALTER TABLE public.company_location_fees ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_location_fees_staff_select ON public.company_location_fees
  FOR SELECT TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()));
CREATE POLICY company_location_fees_manager_insert ON public.company_location_fees
  FOR INSERT TO authenticated
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY company_location_fees_manager_update ON public.company_location_fees
  FOR UPDATE TO authenticated
  USING      (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()))
  WITH CHECK (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
CREATE POLICY company_location_fees_manager_delete ON public.company_location_fees
  FOR DELETE TO authenticated
  USING (company_id = (SELECT public.current_staff_company_id()) AND (SELECT public.current_staff_can_manage()));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_location_fees TO authenticated;
REVOKE ALL ON public.company_location_fees FROM anon;

-- ── 3 + 4. site columns, kept inside the row's company ───────────────────────
ALTER TABLE public.vehicles
  ADD COLUMN home_location_id uuid REFERENCES public.company_locations(id) ON DELETE SET NULL;
ALTER TABLE public.booking_requests
  ADD COLUMN pickup_location_id uuid REFERENCES public.company_locations(id) ON DELETE SET NULL,
  ADD COLUMN return_location_id uuid REFERENCES public.company_locations(id) ON DELETE SET NULL,
  ADD COLUMN one_way_fee numeric(10,2) CHECK (one_way_fee IS NULL OR (one_way_fee >= 0 AND one_way_fee <= 100000));
ALTER TABLE public.bookings
  ADD COLUMN pickup_location_id uuid REFERENCES public.company_locations(id) ON DELETE SET NULL,
  ADD COLUMN return_location_id uuid REFERENCES public.company_locations(id) ON DELETE SET NULL,
  ADD COLUMN one_way_fee numeric(10,2) CHECK (one_way_fee IS NULL OR (one_way_fee >= 0 AND one_way_fee <= 100000));

CREATE OR REPLACE FUNCTION public.check_row_locations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  IF TG_TABLE_NAME = 'vehicles' THEN
    v_ids := ARRAY[NEW.home_location_id];
  ELSE
    v_ids := ARRAY[NEW.pickup_location_id, NEW.return_location_id];
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x
              WHERE x IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.company_locations l WHERE l.id = x AND l.company_id = NEW.company_id)) THEN
    RAISE EXCEPTION 'location_company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.check_row_locations() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER vehicles_check_locations
  BEFORE INSERT OR UPDATE OF home_location_id, company_id ON public.vehicles
  FOR EACH ROW WHEN (NEW.home_location_id IS NOT NULL)
  EXECUTE FUNCTION public.check_row_locations();
CREATE TRIGGER booking_requests_check_locations
  BEFORE INSERT OR UPDATE OF pickup_location_id, return_location_id, company_id ON public.booking_requests
  FOR EACH ROW WHEN (NEW.pickup_location_id IS NOT NULL OR NEW.return_location_id IS NOT NULL)
  EXECUTE FUNCTION public.check_row_locations();
CREATE TRIGGER bookings_check_locations
  BEFORE INSERT OR UPDATE OF pickup_location_id, return_location_id, company_id ON public.bookings
  FOR EACH ROW WHEN (NEW.pickup_location_id IS NOT NULL OR NEW.return_location_id IS NOT NULL)
  EXECUTE FUNCTION public.check_row_locations();

-- ── 5. widget: sites, pairs and van home sites ───────────────────────────────
CREATE OR REPLACE FUNCTION public.get_widget_locations(p_company_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cs AS (
    SELECT s.id, coalesce(s.widget_show_prices, false) AS prices
      FROM public.company_settings s
     WHERE s.id = p_company_id AND s.widget_public_enabled = true
  ), locs AS (
    SELECT l.* FROM public.company_locations l JOIN cs ON cs.id = l.company_id WHERE l.active
  )
  SELECT CASE WHEN (SELECT count(*) FROM locs) < 2 THEN NULL ELSE jsonb_build_object(
    'locations', (SELECT jsonb_agg(jsonb_build_object(
                    'id', l.id, 'name', l.name, 'address', l.address, 'map_link', l.map_link,
                    'pickup_time', to_char(l.pickup_time, 'HH24:MI'), 'return_time', to_char(l.return_time, 'HH24:MI'))
                    ORDER BY l.sort_order, l.name) FROM locs l),
    'pairs', coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'from', f.from_location_id, 'to', f.to_location_id,
                    'fee', CASE WHEN (SELECT prices FROM cs) THEN f.fee END))
                    FROM public.company_location_fees f
                   WHERE f.company_id = p_company_id
                     AND f.from_location_id IN (SELECT id FROM locs) AND f.to_location_id IN (SELECT id FROM locs)), '[]'::jsonb),
    'vans', coalesce((SELECT jsonb_object_agg(v.id, v.home_location_id)
                    FROM public.vehicles v
                   WHERE v.company_id = p_company_id AND v.home_location_id IS NOT NULL), '{}'::jsonb)
  ) END
  FROM cs
$$;
REVOKE ALL ON FUNCTION public.get_widget_locations(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_locations(uuid) TO anon, authenticated;

-- ── 6. store the chosen sites on a just-sent request ─────────────────────────
CREATE OR REPLACE FUNCTION public.set_request_locations(p_request_id uuid, p_token uuid, p_pickup uuid, p_return uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r    record;
  v_home uuid;
  v_fee  numeric;
  -- No CASE inside an IF: PL/pgSQL ends an IF condition at the first THEN.
  v_need int := CASE WHEN p_pickup = p_return THEN 1 ELSE 2 END;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_pickup IS NULL OR p_return IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  SELECT r.id, r.company_id, r.status, r.created_at, r.vehicle_id, r.pickup_location_id INTO v_r
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token
   FOR UPDATE;
  IF NOT FOUND OR v_r.status <> 'pending' OR v_r.pickup_location_id IS NOT NULL
     OR v_r.created_at < now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF (SELECT count(*) FROM public.company_locations l
       WHERE l.company_id = v_r.company_id AND l.active AND l.id IN (p_pickup, p_return)) <> v_need THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_location');
  END IF;
  SELECT v.home_location_id INTO v_home FROM public.vehicles v WHERE v.id = v_r.vehicle_id AND v.company_id = v_r.company_id;
  IF v_home IS NOT NULL AND v_home <> p_pickup THEN
    RETURN jsonb_build_object('ok', false, 'error', 'vehicle_elsewhere');
  END IF;
  IF p_pickup <> p_return THEN
    SELECT f.fee INTO v_fee FROM public.company_location_fees f
     WHERE f.company_id = v_r.company_id AND f.from_location_id = p_pickup AND f.to_location_id = p_return;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'one_way_not_offered');
    END IF;
  END IF;
  UPDATE public.booking_requests
     SET pickup_location_id = p_pickup, return_location_id = p_return, one_way_fee = v_fee
   WHERE id = v_r.id;
  RETURN jsonb_build_object('ok', true, 'fee', v_fee);
END;
$$;
REVOKE ALL ON FUNCTION public.set_request_locations(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_request_locations(uuid, uuid, uuid, uuid) TO anon, authenticated;

-- ── 7. request → booking: copy the sites and use the sites' own times ────────
CREATE OR REPLACE FUNCTION public.copy_request_locations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tz text := public.company_tz(NEW.company_id);
  v_pt time;
  v_rt time;
BEGIN
  SELECT l.pickup_time INTO v_pt FROM public.company_locations l WHERE l.id = NEW.pickup_location_id AND l.company_id = NEW.company_id;
  SELECT l.return_time INTO v_rt FROM public.company_locations l WHERE l.id = NEW.return_location_id AND l.company_id = NEW.company_id;
  UPDATE public.bookings b
     SET pickup_location_id = NEW.pickup_location_id,
         return_location_id = NEW.return_location_id,
         one_way_fee        = NEW.one_way_fee,
         pickup_at = CASE WHEN v_pt IS NULL THEN b.pickup_at ELSE (NEW.pickup_date + v_pt) AT TIME ZONE v_tz END,
         return_at = CASE WHEN v_rt IS NULL THEN b.return_at ELSE (NEW.return_date + v_rt) AT TIME ZONE v_tz END
   WHERE b.id = NEW.booking_id AND b.company_id = NEW.company_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.copy_request_locations() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER booking_requests_copy_locations
  AFTER UPDATE OF booking_id ON public.booking_requests
  FOR EACH ROW
  WHEN (NEW.booking_id IS NOT NULL AND OLD.booking_id IS DISTINCT FROM NEW.booking_id AND NEW.pickup_location_id IS NOT NULL)
  EXECUTE FUNCTION public.copy_request_locations();

-- ── 8. guest trip info: the booking's sites ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.booking_locations_json(p_booking uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE WHEN b.pickup_location_id IS NULL AND b.return_location_id IS NULL THEN NULL ELSE jsonb_build_object(
    'pickup', (SELECT jsonb_build_object('name', l.name, 'address', l.address, 'map_link', l.map_link)
                 FROM public.company_locations l WHERE l.id = b.pickup_location_id AND l.company_id = b.company_id),
    'return', (SELECT jsonb_build_object('name', l.name, 'address', l.address, 'map_link', l.map_link)
                 FROM public.company_locations l WHERE l.id = b.return_location_id AND l.company_id = b.company_id),
    'one_way_fee', b.one_way_fee) END
    FROM public.bookings b WHERE b.id = p_booking
$$;
REVOKE ALL ON FUNCTION public.booking_locations_json(uuid) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  def text;
  n   int;
  pat text := '''cancellation'',\s*coalesce\(s\.cancellation_tiers,';
BEGIN
  def := pg_get_functiondef('public.get_guest_trip_info(text, uuid)'::regprocedure);
  SELECT count(*) INTO n FROM regexp_matches(def, pat, 'g');
  IF n <> 1 THEN
    RAISE EXCEPTION 'get_guest_trip_info: expected exactly one match, found %; the live definition differs', n;
  END IF;
  EXECUTE regexp_replace(def, pat, '''locations'', public.booking_locations_json(b.id), ''cancellation'', coalesce(s.cancellation_tiers,');
END
$$;

COMMIT;
