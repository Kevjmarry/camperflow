-- Rollback of 253: policies back to the live text of 2027-01-02 (pg_policies), guards removed,
-- staff_profiles_lock_guard back to the 251 definition.
-- Data is not changed back: a set-up tick that 253's guards switched off for a new manager stays off.

BEGIN;

-- booking_charges
ALTER POLICY "booking_charges_manager_delete" ON public.booking_charges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "booking_charges_manager_insert" ON public.booking_charges
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "booking_charges_manager_update" ON public.booking_charges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

-- booking_charge_overrides
ALTER POLICY "booking_charge_overrides_manager_delete" ON public.booking_charge_overrides
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "booking_charge_overrides_manager_insert" ON public.booking_charge_overrides
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_charge_overrides.charge_id) AND (c.company_id = booking_charge_overrides.company_id)))) AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = booking_charge_overrides.vehicle_id) AND (v.company_id = booking_charge_overrides.company_id))))));

ALTER POLICY "booking_charge_overrides_manager_update" ON public.booking_charge_overrides
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_charge_overrides.charge_id) AND (c.company_id = booking_charge_overrides.company_id)))) AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = booking_charge_overrides.vehicle_id) AND (v.company_id = booking_charge_overrides.company_id))))));

-- booking_package_items
ALTER POLICY "booking_package_items_manager_delete" ON public.booking_package_items
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "booking_package_items_manager_insert" ON public.booking_package_items
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_package_items.package_id) AND (c.company_id = booking_package_items.company_id) AND (c.kind = 'package'::text))))));

ALTER POLICY "booking_package_items_manager_update" ON public.booking_package_items
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM booking_charges c
  WHERE ((c.id = booking_package_items.package_id) AND (c.company_id = booking_package_items.company_id) AND (c.kind = 'package'::text))))));

-- rate_seasons
ALTER POLICY "rate_seasons_manager_delete" ON public.rate_seasons
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "rate_seasons_manager_insert" ON public.rate_seasons
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "rate_seasons_manager_update" ON public.rate_seasons
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

-- rate_season_ranges
ALTER POLICY "rate_season_ranges_manager_delete" ON public.rate_season_ranges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "rate_season_ranges_manager_insert" ON public.rate_season_ranges
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = rate_season_ranges.season_id) AND (s.company_id = rate_season_ranges.company_id))))));

ALTER POLICY "rate_season_ranges_manager_update" ON public.rate_season_ranges
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = rate_season_ranges.season_id) AND (s.company_id = rate_season_ranges.company_id))))));

-- vehicle_rates
ALTER POLICY "vehicle_rates_manager_delete" ON public.vehicle_rates
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "vehicle_rates_manager_insert" ON public.vehicle_rates
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = vehicle_rates.vehicle_id) AND (v.company_id = vehicle_rates.company_id)))) AND ((season_id IS NULL) OR (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = vehicle_rates.season_id) AND (s.company_id = vehicle_rates.company_id)))))));

ALTER POLICY "vehicle_rates_manager_update" ON public.vehicle_rates
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND (EXISTS ( SELECT 1
   FROM vehicles v
  WHERE ((v.id = vehicle_rates.vehicle_id) AND (v.company_id = vehicle_rates.company_id)))) AND ((season_id IS NULL) OR (EXISTS ( SELECT 1
   FROM rate_seasons s
  WHERE ((s.id = vehicle_rates.season_id) AND (s.company_id = vehicle_rates.company_id)))))));

-- extras
ALTER POLICY "extras_manager_delete" ON public.extras
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "extras_manager_insert" ON public.extras
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND ((category_id IS NULL) OR (EXISTS ( SELECT 1
   FROM extra_categories c
  WHERE ((c.id = extras.category_id) AND (c.company_id = extras.company_id)))))));

ALTER POLICY "extras_manager_update" ON public.extras
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage() AND ((category_id IS NULL) OR (EXISTS ( SELECT 1
   FROM extra_categories c
  WHERE ((c.id = extras.category_id) AND (c.company_id = extras.company_id)))))));

-- extra_categories
ALTER POLICY "extra_categories_manager_delete" ON public.extra_categories
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "extra_categories_manager_insert" ON public.extra_categories
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "extra_categories_manager_update" ON public.extra_categories
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

-- extra_units
ALTER POLICY "extra_units_manager_delete" ON public.extra_units
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "extra_units_manager_insert" ON public.extra_units
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "extra_units_manager_update" ON public.extra_units
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

-- discounts
ALTER POLICY "discounts_manager_delete" ON public.discounts
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "discounts_manager_insert" ON public.discounts
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "discounts_manager_update" ON public.discounts
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

-- company_locations
ALTER POLICY "company_locations_manager_delete" ON public.company_locations
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "company_locations_manager_insert" ON public.company_locations
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "company_locations_manager_update" ON public.company_locations
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

-- company_location_fees
ALTER POLICY "company_location_fees_manager_delete" ON public.company_location_fees
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "company_location_fees_manager_insert" ON public.company_location_fees
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "company_location_fees_manager_update" ON public.company_location_fees
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

-- company_email_senders
ALTER POLICY "company_email_senders_manager_insert" ON public.company_email_senders
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "company_email_senders_manager_update" ON public.company_email_senders
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

-- booking_slots
ALTER POLICY "booking_slots_manager_delete" ON public.booking_slots
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "booking_slots_manager_insert" ON public.booking_slots
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "booking_slots_manager_update" ON public.booking_slots
  USING (((company_id = current_staff_company_id()) AND current_staff_can_manage()))
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

-- company_documents
ALTER POLICY "Managers delete own company documents" ON public.company_documents
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "Managers add own company documents" ON public.company_documents
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "Managers update own company documents" ON public.company_documents
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

-- guest_message_settings
ALTER POLICY "guest_message_settings_manager_delete" ON public.guest_message_settings
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "guest_message_settings_manager_insert" ON public.guest_message_settings
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

ALTER POLICY "guest_message_settings_manager_update" ON public.guest_message_settings
  USING (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)))
  WITH CHECK (((company_id = ( SELECT current_staff_company_id() AS current_staff_company_id)) AND ( SELECT current_staff_can_manage() AS current_staff_can_manage)));

-- legal_reviews
ALTER POLICY "legal_reviews_manager_insert" ON public.legal_reviews
  WITH CHECK (((company_id = current_staff_company_id()) AND current_staff_can_manage()));

ALTER POLICY "companies_staff_update_own" ON public.companies
  USING ((id = current_staff_company_id()))
  WITH CHECK ((id = current_staff_company_id()));

ALTER POLICY "company_settings_staff_update" ON public.company_settings
  USING ((id = current_staff_company_id()))
  WITH CHECK ((id = current_staff_company_id()));

DROP TRIGGER IF EXISTS aa_company_settings_setup_guard ON public.company_settings;
DROP FUNCTION IF EXISTS public.company_settings_setup_guard();

DROP TRIGGER IF EXISTS staff_profiles_insert_guard ON public.staff_profiles;
DROP FUNCTION IF EXISTS public.staff_profiles_insert_guard();

-- staff_profiles_lock_guard: the 251 definition.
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

  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.staff_profiles_lock_guard() FROM PUBLIC, anon, authenticated;

COMMIT;
