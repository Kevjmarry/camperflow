-- Rollback for migration 196: demo_restore back to its live 146/147/148 definition (no sites,
-- fees, discounts, vouchers or payments in the reset; vehicles upserted with every column).
-- Undoes the three edits of 196 on the live definition; privileges are kept.

DO $do$
DECLARE
  v_old text;
  v_new text;
  v_cut int;
  v_end int;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_old;

  v_new := replace(v_old,
    $q$'rate_seasons', 'rate_season_ranges', 'vehicle_rates',
    'company_locations', 'company_location_fees', 'discounts', 'vouchers',
    'bookings', 'booking_payments', 'vehicle_blocks', 'vehicle_compliance',$q$,
    $q$'rate_seasons', 'rate_season_ranges', 'vehicle_rates',
    'bookings', 'vehicle_blocks', 'vehicle_compliance',$q$);

  v_new := replace(v_new,
    $q$      -- The home site goes in after the sites (below): they may not exist yet.
      v_rows := (SELECT jsonb_agg(r - 'home_location_id') FROM jsonb_array_elements(p_snapshot -> 'vehicles') r);$q$,
    $q$      v_rows := p_snapshot -> 'vehicles';$q$);

  -- Drop the block 196 added (from the home-sites comment up to the company settings comment).
  v_cut := strpos(v_new, $q$    -- ── Vehicles' home sites, now that the sites are in$q$);
  v_end := strpos(v_new, $q$    -- ── Company settings: upsert last$q$);
  IF v_cut > 0 AND v_end > v_cut THEN
    v_new := substr(v_new, 1, v_cut - 1) || substr(v_new, v_end);
  END IF;

  IF v_new = v_old THEN
    RAISE EXCEPTION 'demo_restore: 196 changes not found (already rolled back?)';
  END IF;
  EXECUTE v_new;
END;
$do$;
