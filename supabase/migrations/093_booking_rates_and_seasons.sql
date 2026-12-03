-- Migration 093: rental prices per vehicle, with seasons (booking system, PR 1 of 7)
--
-- What it adds:
--   - company_settings.booking_price_unit  'night' | 'day'  (how the company charges)
--   - company_settings.booking_currency    ISO code, default 'EUR' (prices include VAT)
--   - rate_seasons:  named date ranges per company (one-off dates, e.g. "Summer 2027"),
--                    optional minimum nights. Seasons of one company may not overlap.
--   - vehicle_rates: price per vehicle; season_id NULL = the vehicle's base price.
--                    At most one base price per vehicle and one price per vehicle+season.
--   - current_staff_can_manage(): true when the logged-in staff user is an admin or has
--                    can_manage (same rule the staff UI uses for "admin").
--
-- Access:
--   - Staff read their own company's seasons and rates; only admins/managers write them.
--   - A rate's vehicle and season must belong to the rate's company.
--   - anon: no access. New company_settings columns stay hidden from anon (091 grants
--     anon an explicit column list).
--
-- Rollback: supabase/rollback/093_rollback.sql

BEGIN;

-- Needed for the "seasons may not overlap" exclusion constraint (uuid equality in GiST).
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

-- ── Company-level pricing settings ───────────────────────────────────────────

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS booking_price_unit text NOT NULL DEFAULT 'night'
    CHECK (booking_price_unit IN ('night', 'day')),
  ADD COLUMN IF NOT EXISTS booking_currency text NOT NULL DEFAULT 'EUR'
    CHECK (booking_currency ~ '^[A-Z]{3}$');

-- ── Helper: may the current staff user manage company settings? ─────────────

CREATE OR REPLACE FUNCTION public.current_staff_can_manage()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM   public.staff_profiles
    WHERE  auth_user_id = auth.uid()
      AND  (role = 'admin' OR can_manage = true)
  )
$$;

REVOKE ALL ON FUNCTION public.current_staff_can_manage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_staff_can_manage() TO authenticated;

-- ── Seasons ──────────────────────────────────────────────────────────────────

CREATE TABLE public.rate_seasons (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name        text        NOT NULL CHECK (length(trim(name)) > 0),
  start_date  date        NOT NULL,
  end_date    date        NOT NULL,                      -- inclusive
  min_nights  integer     CHECK (min_nights IS NULL OR min_nights >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CONSTRAINT rate_seasons_no_overlap EXCLUDE USING gist (
    company_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  )
);

CREATE INDEX idx_rate_seasons_company_id ON public.rate_seasons(company_id);

-- ── Vehicle rates ────────────────────────────────────────────────────────────

CREATE TABLE public.vehicle_rates (
  id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid          NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  vehicle_id  uuid          NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  season_id   uuid          REFERENCES public.rate_seasons(id) ON DELETE CASCADE,  -- NULL = base price
  price       numeric(10,2) NOT NULL CHECK (price >= 0),
  min_nights  integer       CHECK (min_nights IS NULL OR min_nights >= 1),
  created_at  timestamptz   NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX vehicle_rates_one_base_per_vehicle
  ON public.vehicle_rates(vehicle_id) WHERE season_id IS NULL;
CREATE UNIQUE INDEX vehicle_rates_one_per_vehicle_season
  ON public.vehicle_rates(vehicle_id, season_id) WHERE season_id IS NOT NULL;
CREATE INDEX idx_vehicle_rates_company_id ON public.vehicle_rates(company_id);

-- ── Row level security ───────────────────────────────────────────────────────

ALTER TABLE public.rate_seasons  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_rates ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.rate_seasons, public.vehicle_rates FROM anon;
REVOKE ALL ON public.rate_seasons, public.vehicle_rates FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rate_seasons, public.vehicle_rates TO authenticated;

CREATE POLICY rate_seasons_staff_select ON public.rate_seasons
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY rate_seasons_manager_insert ON public.rate_seasons
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY rate_seasons_manager_update ON public.rate_seasons
  FOR UPDATE TO authenticated
  USING      (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY rate_seasons_manager_delete ON public.rate_seasons
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

CREATE POLICY vehicle_rates_staff_select ON public.vehicle_rates
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY vehicle_rates_manager_insert ON public.vehicle_rates
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND public.current_staff_can_manage()
    AND EXISTS (SELECT 1 FROM public.vehicles v
                WHERE v.id = vehicle_id AND v.company_id = vehicle_rates.company_id)
    AND (season_id IS NULL OR EXISTS (SELECT 1 FROM public.rate_seasons s
                WHERE s.id = season_id AND s.company_id = vehicle_rates.company_id))
  );

CREATE POLICY vehicle_rates_manager_update ON public.vehicle_rates
  FOR UPDATE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage())
  WITH CHECK (
    company_id = public.current_staff_company_id()
    AND public.current_staff_can_manage()
    AND EXISTS (SELECT 1 FROM public.vehicles v
                WHERE v.id = vehicle_id AND v.company_id = vehicle_rates.company_id)
    AND (season_id IS NULL OR EXISTS (SELECT 1 FROM public.rate_seasons s
                WHERE s.id = season_id AND s.company_id = vehicle_rates.company_id))
  );

CREATE POLICY vehicle_rates_manager_delete ON public.vehicle_rates
  FOR DELETE TO authenticated
  USING (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

COMMIT;
