-- Migration 098: what the widget's booking-request form needs (booking system, PR 5 of 7)
--
-- get_widget_request_options(p_company_id): read-only, callable by anon. Returns NULL unless
-- the company has BOTH widget_public_enabled and booking_requests_enabled on. Otherwise:
--   { extras:   [{ catalog_extra_id, name, name_i18n, max_quantity, disabled_for: [vehicle_id] }],
--     packages: [{ id, name_i18n, description_i18n, disabled_for: [vehicle_id],
--                  items: [{ catalog_extra_id, quantity }] }],
--     held:     [{ vehicle_id, pickup_date, return_date }] }
--   - extras/packages: active charges only. Extras are named from the company's extras
--     catalog. disabled_for = widget vehicles that switched the charge off (overrides).
--     No prices here: those stay behind widget_show_prices (get_widget_pricing, 096).
--   - held: dates held by pending (not yet expired) or confirmed requests on widget vehicles,
--     so the calendar can show them as taken. Vehicle and dates only, no guest details.
--
-- Rollback: supabase/rollback/098_rollback.sql

BEGIN;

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

COMMIT;
