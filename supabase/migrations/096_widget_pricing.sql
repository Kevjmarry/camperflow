-- Migration 096: prices in the public booking widget (booking system, PR 3 of 7)
--
-- What it adds:
--   - company_settings.widget_show_prices (default false): the company's switch to show
--     estimated prices in the booking widget. Hidden from anon (091 grants anon a column list).
--   - get_widget_pricing(p_company_id): read-only, callable by anon. Returns the company's
--     public price list as JSON, or NULL unless BOTH widget_public_enabled and
--     widget_show_prices are on. Only vehicles shown in the widget (widget_vehicle_ids, or all
--     of the company's vehicles when that is empty) and only active charges are included.
--     No customer data, no writes. Prices are meant to be public once the switch is on.
--
--   JSON shape:
--     { unit, currency,
--       seasons:       [{ id, start_date, end_date, min_nights }],
--       rates:         [{ vehicle_id, season_id, price, min_nights }],
--       charges:       [{ id, kind, catalog_extra_id, name_i18n, description_i18n, calc, amount, max_quantity }],
--       overrides:     [{ charge_id, vehicle_id, disabled, amount }],
--       package_items: [{ package_id, catalog_extra_id, quantity }] }
--
-- Rollback: supabase/rollback/096_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS widget_show_prices boolean NOT NULL DEFAULT false;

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

COMMIT;
