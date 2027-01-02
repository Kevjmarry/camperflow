-- 253: set-up tick, step 2 (Kevin 2027-01-02). Step 1 (251) hid the set-up pages; this makes the
-- database refuse the same writes from a manager without the tick.
--
--   1. The write policies of the tables only the set-up pages write (prices, fees, extras, discounts,
--      sites, booking slots, documents, guest messages, e-mail sender, legal reviews) ask for
--      current_staff_can_setup() instead of current_staff_can_manage(). Everything else in each
--      policy is the live text (pg_policies, 2027-01-02).
--   2. companies: UPDATE was open to every staff member of the company; now set-up rights.
--   3. company_settings: UPDATE was open to every staff member; now managers, and a guard lets a
--      manager without the tick change only the daily switches (job mode, workshop jobs, request
--      hold time, time-off approval, gift vouchers, the ID-photo marker). Any new column is
--      set-up-only until it is added to that list.
--   4. staff_profiles: someone without set-up rights cannot add an admin, a manager they add or
--      promote does not get the tick, and they cannot change the e-mail or the active switch of
--      someone who has set-up rights (the invite route links a login to the stored e-mail).
--
-- save_rate_season / save_season_calendar run as the caller, so the policies above cover them.
-- Not covered (later step): SECURITY DEFINER functions and service-role routes that check "manager"
-- inside (publish_terms_version, set_company_connect, create/revoke_webmaster_link, contract
-- templates, the website-documents upload).
-- Rollback: supabase/rollback/253_rollback.sql

BEGIN;

-- 1. Set-up tables -----------------------------------------------------------------------------

-- booking_charges
ALTER POLICY "booking_charges_manager_delete" ON public.booking_charges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "booking_charges_manager_insert" ON public.booking_charges
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "booking_charges_manager_update" ON public.booking_charges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

-- booking_charge_overrides
ALTER POLICY "booking_charge_overrides_manager_delete" ON public.booking_charge_overrides
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "booking_charge_overrides_manager_insert" ON public.booking_charge_overrides
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_charge_overrides.charge_id) AND (c.company_id = booking_charge_overrides.company_id)))) AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = booking_charge_overrides.vehicle_id) AND (v.company_id = booking_charge_overrides.company_id))))));

ALTER POLICY "booking_charge_overrides_manager_update" ON public.booking_charge_overrides
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_charge_overrides.charge_id) AND (c.company_id = booking_charge_overrides.company_id)))) AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = booking_charge_overrides.vehicle_id) AND (v.company_id = booking_charge_overrides.company_id))))));

-- booking_package_items
ALTER POLICY "booking_package_items_manager_delete" ON public.booking_package_items
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "booking_package_items_manager_insert" ON public.booking_package_items
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_package_items.package_id) AND (c.company_id = booking_package_items.company_id) AND (c.kind = 'package'::text))))));

ALTER POLICY "booking_package_items_manager_update" ON public.booking_package_items
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_package_items.package_id) AND (c.company_id = booking_package_items.company_id) AND (c.kind = 'package'::text))))));

-- rate_seasons
ALTER POLICY "rate_seasons_manager_delete" ON public.rate_seasons
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "rate_seasons_manager_insert" ON public.rate_seasons
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "rate_seasons_manager_update" ON public.rate_seasons
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

-- rate_season_ranges
ALTER POLICY "rate_season_ranges_manager_delete" ON public.rate_season_ranges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "rate_season_ranges_manager_insert" ON public.rate_season_ranges
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = rate_season_ranges.season_id) AND (s.company_id = rate_season_ranges.company_id))))));

ALTER POLICY "rate_season_ranges_manager_update" ON public.rate_season_ranges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = rate_season_ranges.season_id) AND (s.company_id = rate_season_ranges.company_id))))));

-- vehicle_rates
ALTER POLICY "vehicle_rates_manager_delete" ON public.vehicle_rates
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "vehicle_rates_manager_insert" ON public.vehicle_rates
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = vehicle_rates.vehicle_id) AND (v.company_id = vehicle_rates.company_id)))) AND ((season_id IS NULL) OR (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = vehicle_rates.season_id) AND (s.company_id = vehicle_rates.company_id)))))));

ALTER POLICY "vehicle_rates_manager_update" ON public.vehicle_rates
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = vehicle_rates.vehicle_id) AND (v.company_id = vehicle_rates.company_id)))) AND ((season_id IS NULL) OR (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = vehicle_rates.season_id) AND (s.company_id = vehicle_rates.company_id)))))));

-- extras
ALTER POLICY "extras_manager_delete" ON public.extras
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "extras_manager_insert" ON public.extras
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND ((category_id IS NULL) OR (EXISTS ( SELECT 1
   FROM extra_categories c
  WHERE ((c.id = extras.category_id) AND (c.company_id = extras.company_id)))))));

ALTER POLICY "extras_manager_update" ON public.extras
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup() AND ((category_id IS NULL) OR (EXISTS ( SELECT 1
   FROM extra_categories c
  WHERE ((c.id = extras.category_id) AND (c.company_id = extras.company_id)))))));

-- extra_categories
ALTER POLICY "extra_categories_manager_delete" ON public.extra_categories
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "extra_categories_manager_insert" ON public.extra_categories
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "extra_categories_manager_update" ON public.extra_categories
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

-- extra_units
ALTER POLICY "extra_units_manager_delete" ON public.extra_units
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "extra_units_manager_insert" ON public.extra_units
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "extra_units_manager_update" ON public.extra_units
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

-- discounts
ALTER POLICY "discounts_manager_delete" ON public.discounts
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "discounts_manager_insert" ON public.discounts
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "discounts_manager_update" ON public.discounts
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

-- company_locations
ALTER POLICY "company_locations_manager_delete" ON public.company_locations
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "company_locations_manager_insert" ON public.company_locations
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "company_locations_manager_update" ON public.company_locations
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

-- company_location_fees
ALTER POLICY "company_location_fees_manager_delete" ON public.company_location_fees
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "company_location_fees_manager_insert" ON public.company_location_fees
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "company_location_fees_manager_update" ON public.company_location_fees
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

-- company_email_senders
ALTER POLICY "company_email_senders_manager_insert" ON public.company_email_senders
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "company_email_senders_manager_update" ON public.company_email_senders
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

-- booking_slots
ALTER POLICY "booking_slots_manager_delete" ON public.booking_slots
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "booking_slots_manager_insert" ON public.booking_slots
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

ALTER POLICY "booking_slots_manager_update" ON public.booking_slots
  USING (((company_id = current_staff_company_id()) AND current_staff_can_setup()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

-- company_documents
ALTER POLICY "Managers delete own company documents" ON public.company_documents
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "Managers add own company documents" ON public.company_documents
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "Managers update own company documents" ON public.company_documents
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

-- guest_message_settings
ALTER POLICY "guest_message_settings_manager_delete" ON public.guest_message_settings
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "guest_message_settings_manager_insert" ON public.guest_message_settings
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

ALTER POLICY "guest_message_settings_manager_update" ON public.guest_message_settings
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_setup() AS current_staff_can_setup)));

-- legal_reviews
ALTER POLICY "legal_reviews_manager_insert" ON public.legal_reviews
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_setup()));

-- 2. companies ---------------------------------------------------------------------------------
ALTER POLICY "companies_staff_update_own" ON public.companies
  USING ((id = current_staff_company_id()) AND current_staff_can_setup())
  WITH CHECK ((id = current_staff_company_id()) AND current_staff_can_setup());

-- 3. company_settings --------------------------------------------------------------------------
ALTER POLICY "company_settings_staff_update" ON public.company_settings
  USING ((id = current_staff_company_id()) AND current_staff_can_manage())
  WITH CHECK ((id = current_staff_company_id()) AND current_staff_can_manage());

CREATE OR REPLACE FUNCTION public.company_settings_setup_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  -- What a manager WITHOUT the set-up tick may still change (Team, Requests, Problems, Vouchers pages).
  daily text[] := ARRAY[
    'job_mode', 'workshop_jobs_enabled', 'request_hold_hours', 'staff_time_off_approval',
    'vouchers_enabled', 'voucher_widget_enabled', 'voucher_min_amount', 'voucher_validity_months',
    'voucher_vat_mode', 'voucher_terms', 'voucher_terms_i18n', 'voucher_presets',
    'id_photos_secured_at', 'updated_at'
  ];
BEGIN
  -- Service role, SQL editor, migrations and SECURITY DEFINER functions are not a signed-in browser.
  IF auth.uid() IS NULL OR current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;
  IF coalesce(public.current_staff_can_setup(), false) THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - daily) IS DISTINCT FROM (to_jsonb(OLD) - daily) THEN
    RAISE EXCEPTION 'Only someone who can edit set-up can change these company settings' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.company_settings_setup_guard() FROM PUBLIC, anon, authenticated;

-- "aa_": BEFORE triggers run in name order; this one must see the row before any other trigger edits it.
DROP TRIGGER IF EXISTS aa_company_settings_setup_guard ON public.company_settings;
CREATE TRIGGER aa_company_settings_setup_guard
  BEFORE UPDATE ON public.company_settings
  FOR EACH ROW EXECUTE FUNCTION public.company_settings_setup_guard();

-- 4. staff_profiles ----------------------------------------------------------------------------
-- staff_profiles_lock_guard: live definition from 251, plus the promotion rule at the end.
CREATE OR REPLACE FUNCTION public.staff_profiles_lock_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- No signed-in user = service role, SQL editor or migrations.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  -- [232] The support switch functions move a login (SECURITY DEFINER, never 'authenticated').
  IF current_setting('cf.support_switch', true) = 'on' AND current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'The company and login of a staff profile cannot be changed' USING ERRCODE = '42501';
  END IF;

  IF (NEW.role IS DISTINCT FROM OLD.role
      OR NEW.can_manage IS DISTINCT FROM OLD.can_manage
      OR NEW.can_clean IS DISTINCT FROM OLD.can_clean
      OR NEW.can_mechanical IS DISTINCT FROM OLD.can_mechanical
      OR NEW.is_trainee IS DISTINCT FROM OLD.is_trainee /* [239] */
      OR NEW.can_handover IS DISTINCT FROM OLD.can_handover /* [246] */
      OR NEW.can_setup IS DISTINCT FROM OLD.can_setup /* [251] */
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND NOT (coalesce(public.current_user_can_manage_staff(), false)
              AND OLD.company_id = public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'Only a manager can change roles, permissions or active status' USING ERRCODE = '42501';
  END IF;

  -- [251] The set-up tick and the admin role: only from someone who has set-up rights.
  IF (NEW.can_setup IS DISTINCT FROM OLD.can_setup
      OR (NEW.role IS DISTINCT FROM OLD.role AND 'admin' IN (NEW.role, OLD.role)))
     AND NOT coalesce(public.current_staff_can_setup(), false) THEN
    RAISE EXCEPTION 'Only someone who can edit set-up can change the set-up tick or the admin role' USING ERRCODE = '42501';
  END IF;

  -- [253] The e-mail and the active switch of someone who has set-up rights: only from someone who
  -- has them too. (A login is linked to the stored e-mail, so changing it would hand over the account.)
  IF (nullif(btrim(coalesce(NEW.email, '')), '') IS DISTINCT FROM nullif(btrim(coalesce(OLD.email, '')), '')
      OR NEW.active IS DISTINCT FROM OLD.active)
     AND (OLD.role = 'admin' OR (OLD.can_manage IS TRUE AND OLD.can_setup IS TRUE))
     AND NOT coalesce(public.current_staff_can_setup(), false) THEN
    RAISE EXCEPTION 'Only someone who can edit set-up can change the e-mail or active status of a person with set-up rights' USING ERRCODE = '42501';
  END IF;

  -- [253] Someone without set-up rights who makes a colleague a manager gets a manager without the
  -- tick (the tick defaults to true, so the promotion would otherwise hand out set-up rights).
  IF NEW.can_manage IS TRUE AND OLD.can_manage IS NOT TRUE
     AND NOT coalesce(public.current_staff_can_setup(), false) THEN
    NEW.can_setup := false;
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.staff_profiles_insert_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Sign-up and the support switch add people as the service role or inside SECURITY DEFINER functions.
  IF auth.uid() IS NULL OR current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;
  IF coalesce(public.current_staff_can_setup(), false) THEN
    RETURN NEW;
  END IF;
  IF NEW.role = 'admin' THEN
    RAISE EXCEPTION 'Only someone who can edit set-up can add an admin' USING ERRCODE = '42501';
  END IF;
  IF NEW.can_manage IS TRUE THEN
    NEW.can_setup := false;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_insert_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS staff_profiles_insert_guard ON public.staff_profiles;
CREATE TRIGGER staff_profiles_insert_guard
  BEFORE INSERT ON public.staff_profiles
  FOR EACH ROW EXECUTE FUNCTION public.staff_profiles_insert_guard();

COMMIT;
