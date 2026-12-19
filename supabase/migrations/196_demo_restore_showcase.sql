-- 196: "Reset demo" also restores the newer demo features (demo showcase, 2026-12-19).
--
-- demo_restore (146, edited by 147/148) also accepts and replaces, for Alpine only and with the
-- same checks as every other table: company_locations, company_location_fees, discounts,
-- vouchers and booking_payments.
--   - Sites, fees, discounts and vouchers go in before bookings; payments right after bookings
--     (deletes run in reverse, so payments go before the vouchers they may point at).
--   - Vehicles are upserted without home_location_id (the sites may not be in yet); it is set
--     after the inserts.
--   - The payment (PF-) and voucher (V-) number counters move past the restored numbers, so a new
--     payment or voucher never gets a number that is already taken.
-- Done by editing the live definition, like 147 and 148; privileges are kept. Each edit must
-- find its text, otherwise nothing changes.
-- Rollback: supabase/rollback/196_rollback.sql

DO $do$
DECLARE
  v_old text;
  v_new text;
  v_step text;
BEGIN
  SELECT pg_get_functiondef('public.demo_restore(jsonb, boolean)'::regprocedure) INTO v_old;
  v_new := v_old;

  -- 1. The new tables in the list.
  v_step := v_new;
  v_new := replace(v_new,
    $q$'rate_seasons', 'rate_season_ranges', 'vehicle_rates',
    'bookings', 'vehicle_blocks', 'vehicle_compliance',$q$,
    $q$'rate_seasons', 'rate_season_ranges', 'vehicle_rates',
    'company_locations', 'company_location_fees', 'discounts', 'vouchers',
    'bookings', 'booking_payments', 'vehicle_blocks', 'vehicle_compliance',$q$);
  IF v_new = v_step THEN RAISE EXCEPTION 'demo_restore: table list not found (already applied?)'; END IF;

  -- 2. Vehicles upserted without their home site.
  v_step := v_new;
  v_new := replace(v_new,
    $q$      v_rows := p_snapshot -> 'vehicles';$q$,
    $q$      -- [196] The home site goes in after the sites (below): they may not exist yet.
      v_rows := (SELECT jsonb_agg(r - 'home_location_id') FROM jsonb_array_elements(p_snapshot -> 'vehicles') r);$q$);
  IF v_new = v_step THEN RAISE EXCEPTION 'demo_restore: vehicles upsert not found'; END IF;

  -- 3. Home sites and number counters, just before the company settings upsert.
  v_step := v_new;
  v_new := replace(v_new,
    $q$    IF p_snapshot ? 'company_settings' AND jsonb_array_length(p_snapshot -> 'company_settings') > 0 THEN$q$,
    $q$    -- [196] Vehicles' home sites, now that the sites are in.
    IF p_snapshot ? 'vehicles' THEN
      UPDATE public.vehicles v
         SET home_location_id = nullif(r ->> 'home_location_id', '')::uuid
        FROM jsonb_array_elements(p_snapshot -> 'vehicles') r
       WHERE v.id = (r ->> 'id')::uuid AND v.company_id = c_alpine AND r ? 'home_location_id';
    END IF;

    -- [196] Number counters: a new payment / voucher number never repeats a restored one.
    IF p_snapshot ? 'booking_payments' THEN
      INSERT INTO public.payment_number_counters AS c (company_id, year, last_no)
      SELECT c_alpine, split_part(number, '-', 2)::int, max(split_part(number, '-', 3)::int)
        FROM public.booking_payments
       WHERE company_id = c_alpine AND number ~ '^PF-[0-9]{4}-[0-9]+$'
       GROUP BY 2
      ON CONFLICT (company_id, year) DO UPDATE SET last_no = greatest(c.last_no, EXCLUDED.last_no);
    END IF;
    IF p_snapshot ? 'vouchers' THEN
      INSERT INTO public.voucher_number_counters AS c (company_id, year, last_no)
      SELECT c_alpine, split_part(number, '-', 2)::int, max(split_part(number, '-', 3)::int)
        FROM public.vouchers
       WHERE company_id = c_alpine AND number ~ '^V-[0-9]{4}-[0-9]+$'
       GROUP BY 2
      ON CONFLICT (company_id, year) DO UPDATE SET last_no = greatest(c.last_no, EXCLUDED.last_no);
    END IF;
    -- [196 end]

    IF p_snapshot ? 'company_settings' AND jsonb_array_length(p_snapshot -> 'company_settings') > 0 THEN$q$);
  IF v_new = v_step THEN RAISE EXCEPTION 'demo_restore: company settings step not found'; END IF;

  EXECUTE v_new;
END;
$do$;
