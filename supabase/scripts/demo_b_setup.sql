-- One-time setup: "Alpine Demo B (e2e)", a second test-only company for the e2e suite.
--
-- Why: CI runs the Android (Chromium) and iPhone (WebKit) tests at the same time, each against
-- its own demo company, so they can't disturb each other (Alpine for Chromium + desktop,
-- Alpine B for WebKit). Not real data: never use it for anything else.
--
-- What it copies from the Alpine demo company (configuration only, no bookings or guests):
--   companies, company_settings, company_addons, vehicles, rate_seasons, vehicle_rates,
--   booking_charges, booking_package_items, booking_charge_overrides, checklist_templates,
--   checklist_template_items, current legal_documents (terms + contract templates).
-- Every copied row gets a new id; references between them are mapped to the new ids.
-- Vehicle registrations get a "-B" suffix (they are unique across companies).
--
-- Step 2 (after creating the test user in Supabase → Authentication): see the bottom.
-- Undo: supabase/scripts/demo_b_undo.sql

BEGIN;

CREATE TEMP TABLE demo_b_idmap (old uuid PRIMARY KEY, new uuid NOT NULL) ON COMMIT DROP;

-- Replaces ids that point at copied rows, and clears references to Alpine staff.
CREATE FUNCTION pg_temp.demo_b_remap(j jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE k text; v uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY['vehicle_id', 'template_id', 'season_id', 'charge_id', 'package_id'] LOOP
    IF j ? k AND j->>k IS NOT NULL THEN
      SELECT new INTO v FROM demo_b_idmap WHERE old = (j->>k)::uuid;
      IF v IS NOT NULL THEN j := j || jsonb_build_object(k, v); END IF;
    END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['created_by', 'updated_by', 'verified_by'] LOOP
    IF j ? k THEN j := j || jsonb_build_object(k, NULL); END IF;
  END LOOP;
  RETURN j;
END $$;

-- Copies the rows of one table (filter: a WHERE clause on alias t) into company B.
CREATE FUNCTION pg_temp.demo_b_copy(tbl text, filter text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  b constant uuid := 'e2eb0000-0000-4000-8000-00000000000b';
  r record; j jsonb; n uuid; cnt integer := 0;
BEGIN
  FOR r IN EXECUTE format('SELECT to_jsonb(t) AS j FROM public.%I t WHERE %s', tbl, filter) LOOP
    j := pg_temp.demo_b_remap(r.j);
    IF j ? 'company_id' THEN j := j || jsonb_build_object('company_id', b); END IF;
    IF j ? 'id' THEN
      n := gen_random_uuid();
      INSERT INTO demo_b_idmap VALUES ((r.j->>'id')::uuid, n);
      j := j || jsonb_build_object('id', n);
    END IF;
    IF tbl = 'vehicles' THEN
      IF j->>'registration' IS NOT NULL THEN j := j || jsonb_build_object('registration', (j->>'registration') || '-B'); END IF;
      IF j ? 'registration_plate' AND j->>'registration_plate' IS NOT NULL THEN
        j := j || jsonb_build_object('registration_plate', (j->>'registration_plate') || '-B');
      END IF;
    END IF;
    EXECUTE format('INSERT INTO public.%I SELECT * FROM jsonb_populate_record(NULL::public.%I, $1)', tbl, tbl) USING j;
    cnt := cnt + 1;
  END LOOP;
  RETURN cnt;
END $$;

DO $$
DECLARE
  a constant uuid := 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';  -- Alpine demo company
  b constant uuid := 'e2eb0000-0000-4000-8000-00000000000b';  -- Alpine Demo B (e2e)
  af text := format('t.company_id = %L', a);
BEGIN
  IF EXISTS (SELECT 1 FROM public.companies WHERE id = b) THEN
    RAISE EXCEPTION 'Alpine Demo B already exists: nothing to do (run demo_b_undo.sql first to recreate it)';
  END IF;

  -- The company and its settings keep their fixed id.
  INSERT INTO public.companies
  SELECT (jsonb_populate_record(NULL::public.companies,
    to_jsonb(c) || jsonb_build_object('id', b, 'name', 'Alpine Demo B (e2e)',
                                      'stripe_customer_id', NULL, 'stripe_subscription_id', NULL))).*
  FROM public.companies c WHERE c.id = a;

  INSERT INTO public.company_settings
  SELECT (jsonb_populate_record(NULL::public.company_settings,
    to_jsonb(s) || jsonb_build_object('id', b, 'widget_vehicle_ids', NULL))).*
  FROM public.company_settings s WHERE s.id = a;

  -- Migration 111's trigger gives every new company default add-ons; use Alpine's instead.
  DELETE FROM public.company_addons WHERE company_id = b;
  RAISE NOTICE 'company_addons: %',           pg_temp.demo_b_copy('company_addons', af);
  RAISE NOTICE 'vehicles: %',                 pg_temp.demo_b_copy('vehicles', af);
  RAISE NOTICE 'rate_seasons: %',             pg_temp.demo_b_copy('rate_seasons', af);
  RAISE NOTICE 'vehicle_rates: %',            pg_temp.demo_b_copy('vehicle_rates', af);
  RAISE NOTICE 'booking_charges: %',          pg_temp.demo_b_copy('booking_charges', af);
  RAISE NOTICE 'booking_package_items: %',    pg_temp.demo_b_copy('booking_package_items', af);
  RAISE NOTICE 'booking_charge_overrides: %', pg_temp.demo_b_copy('booking_charge_overrides', af);
  RAISE NOTICE 'checklist_templates: %',      pg_temp.demo_b_copy('checklist_templates', af);
  RAISE NOTICE 'checklist_template_items: %', pg_temp.demo_b_copy('checklist_template_items',
    format('t.template_id IN (SELECT id FROM public.checklist_templates WHERE company_id = %L)', a));
  RAISE NOTICE 'legal_documents: %',          pg_temp.demo_b_copy('legal_documents', af || ' AND t.retired_at IS NULL');
END $$;

COMMIT;

-- ── Step 2: link the test user ───────────────────────────────────────────────
-- First create the user in Supabase → Authentication → Users → Add user (email + password,
-- "Auto Confirm User" ticked). Then run this with that email in place of E2E_B_EMAIL:
--
-- (user_id too: the live company_addons policy matches staff_profiles.user_id = auth.uid().)
-- INSERT INTO public.staff_profiles (auth_user_id, user_id, company_id, first_name, last_name, name, email, role, can_manage, can_clean, can_mechanical, active)
-- SELECT u.id, u.id, 'e2eb0000-0000-4000-8000-00000000000b', 'E2E', 'Staff B', 'E2E Staff B', u.email, 'admin', true, true, true, true
--   FROM auth.users u WHERE u.email = 'E2E_B_EMAIL';
--
-- Then stamp the login with its company (storage policies read app_metadata.company_id;
-- signup and invite set it, a user made in the dashboard has none):
--
-- UPDATE auth.users
--    SET raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('company_id', 'e2eb0000-0000-4000-8000-00000000000b')
--  WHERE email = 'E2E_B_EMAIL';
--
-- Check that Alpine B has the same add-ons as Alpine (online_booking, digital_contracts, ...):
--
-- INSERT INTO public.company_addons (company_id, addon_key, enabled, included_in_plan, activated_at)
-- SELECT 'e2eb0000-0000-4000-8000-00000000000b', addon_key, enabled, included_in_plan, activated_at
--   FROM public.company_addons WHERE company_id = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2'
-- ON CONFLICT (company_id, addon_key) DO UPDATE
--    SET enabled = EXCLUDED.enabled, included_in_plan = EXCLUDED.included_in_plan;
