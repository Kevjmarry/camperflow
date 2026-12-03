-- Migration 094: fees, priced extras and packages (booking system, PR 2 of 7)
--
-- What it adds:
--   - booking_charges: one row per fee, priced extra or package of a company.
--       kind 'fee'     automatic charge (service fee, cleaning fee…)
--       kind 'extra'   guest picks it, with a quantity; linked by catalog_extra_id to an item of
--                      company_settings.extras_catalog (names live there, used by checklists)
--       kind 'package' guest picks one (e.g. VIP); includes extras via booking_package_items
--     calc: 'per_booking' | 'per_unit' (per night/day, see company_settings.booking_price_unit)
--           | 'percent' (fees only: % of the rental price, 0–100)
--     name_i18n / description_i18n: { en, de, sk, pl, cs } (fees and packages; extras use the
--     catalog names)
--   - booking_package_items: extras (by catalog id) and quantity included in a package
--   - booking_charge_overrides: per vehicle, switch a charge off or give it its own amount
--
-- Access: same as 093. Staff read their own company's rows; only admins/managers
-- (current_staff_can_manage()) write; every referenced charge/vehicle must belong to the
-- same company; anon has no access.
--
-- Rollback: supabase/rollback/094_rollback.sql

BEGIN;

-- ── Charges ──────────────────────────────────────────────────────────────────

CREATE TABLE public.booking_charges (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid          NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind             text          NOT NULL CHECK (kind IN ('fee', 'extra', 'package')),
  catalog_extra_id text,
  name_i18n        jsonb,
  description_i18n jsonb,
  calc             text          NOT NULL CHECK (calc IN ('per_booking', 'per_unit', 'percent')),
  amount           numeric(10,2) NOT NULL CHECK (amount >= 0),
  max_quantity     integer       NOT NULL DEFAULT 1 CHECK (max_quantity >= 1),
  active           boolean       NOT NULL DEFAULT true,
  sort_order       integer       NOT NULL DEFAULT 0,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  -- extras (and only extras) point at a catalog item
  CHECK ((kind = 'extra') = (catalog_extra_id IS NOT NULL)),
  -- fees and packages need a name object; extras take theirs from the catalog
  CHECK (kind = 'extra' OR jsonb_typeof(name_i18n) = 'object'),
  CHECK (name_i18n IS NULL OR jsonb_typeof(name_i18n) = 'object'),
  CHECK (description_i18n IS NULL OR jsonb_typeof(description_i18n) = 'object'),
  -- percentages only for fees, and at most 100 %
  CHECK (calc <> 'percent' OR (kind = 'fee' AND amount <= 100))
);

CREATE UNIQUE INDEX booking_charges_one_per_catalog_extra
  ON public.booking_charges(company_id, catalog_extra_id) WHERE catalog_extra_id IS NOT NULL;
CREATE INDEX idx_booking_charges_company_id ON public.booking_charges(company_id);

-- ── Package contents ─────────────────────────────────────────────────────────

CREATE TABLE public.booking_package_items (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  package_id       uuid        NOT NULL REFERENCES public.booking_charges(id) ON DELETE CASCADE,
  catalog_extra_id text        NOT NULL,
  quantity         integer     NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (package_id, catalog_extra_id)
);

CREATE INDEX idx_booking_package_items_company_id ON public.booking_package_items(company_id);

-- ── Per-vehicle overrides ────────────────────────────────────────────────────

CREATE TABLE public.booking_charge_overrides (
  id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid          NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  charge_id   uuid          NOT NULL REFERENCES public.booking_charges(id) ON DELETE CASCADE,
  vehicle_id  uuid          NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  disabled    boolean       NOT NULL DEFAULT false,
  amount      numeric(10,2) CHECK (amount IS NULL OR amount >= 0),
  created_at  timestamptz   NOT NULL DEFAULT now(),
  UNIQUE (charge_id, vehicle_id),
  CHECK (disabled OR amount IS NOT NULL)          -- an override must change something
);

CREATE INDEX idx_booking_charge_overrides_company_id ON public.booking_charge_overrides(company_id);

-- ── Row level security ───────────────────────────────────────────────────────

ALTER TABLE public.booking_charges          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_package_items    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_charge_overrides ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.booking_charges, public.booking_package_items, public.booking_charge_overrides FROM anon;
REVOKE ALL ON public.booking_charges, public.booking_package_items, public.booking_charge_overrides FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.booking_charges, public.booking_package_items, public.booking_charge_overrides TO authenticated;

-- booking_charges
CREATE POLICY booking_charges_staff_select ON public.booking_charges
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY booking_charges_manager_insert ON public.booking_charges
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY booking_charges_manager_update ON public.booking_charges
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY booking_charges_manager_delete ON public.booking_charges
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- booking_package_items: the package must be a package of the same company
CREATE POLICY booking_package_items_staff_select ON public.booking_package_items
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY booking_package_items_manager_insert ON public.booking_package_items
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND public.current_staff_can_manage()
    AND EXISTS (SELECT 1 FROM public.booking_charges c
                WHERE c.id = package_id AND c.company_id = booking_package_items.company_id
                  AND c.kind = 'package')
  );

CREATE POLICY booking_package_items_manager_update ON public.booking_package_items
  FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND public.current_staff_can_manage()
    AND EXISTS (SELECT 1 FROM public.booking_charges c
                WHERE c.id = package_id AND c.company_id = booking_package_items.company_id
                  AND c.kind = 'package')
  );

CREATE POLICY booking_package_items_manager_delete ON public.booking_package_items
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

-- booking_charge_overrides: charge and vehicle must belong to the same company
CREATE POLICY booking_charge_overrides_staff_select ON public.booking_charge_overrides
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY booking_charge_overrides_manager_insert ON public.booking_charge_overrides
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND public.current_staff_can_manage()
    AND EXISTS (SELECT 1 FROM public.booking_charges c
                WHERE c.id = charge_id AND c.company_id = booking_charge_overrides.company_id)
    AND EXISTS (SELECT 1 FROM public.vehicles v
                WHERE v.id = vehicle_id AND v.company_id = booking_charge_overrides.company_id)
  );

CREATE POLICY booking_charge_overrides_manager_update ON public.booking_charge_overrides
  FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND public.current_staff_can_manage()
    AND EXISTS (SELECT 1 FROM public.booking_charges c
                WHERE c.id = charge_id AND c.company_id = booking_charge_overrides.company_id)
    AND EXISTS (SELECT 1 FROM public.vehicles v
                WHERE v.id = vehicle_id AND v.company_id = booking_charge_overrides.company_id)
  );

CREATE POLICY booking_charge_overrides_manager_delete ON public.booking_charge_overrides
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

COMMIT;
