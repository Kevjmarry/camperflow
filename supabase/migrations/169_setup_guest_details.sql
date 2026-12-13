-- Migration 169: setup details asked for during the Epic Vans setup (PR 3, queue items 18, 31, 32).
--
-- 1. vehicles.child_berths: "4 + 1 child" — how many of the berths are for a child (optional).
--    Staff only (vehicles has no anon access); shown on the vehicle page and the contract.
-- 2. company_settings.deposit_return_days + deposit_return_working_days: "the deposit is returned
--    within 3 working days" as a real setting (was free text in note_deposit only). Used by the
--    preloaded guest texts ({deposit_return}) on guest pages, so anon may read these two columns.
-- 3. company_settings.faq_url: the company's own FAQ page; guests see "More questions? See our FAQ".
--    http(s) only. Anon may read it (guest FAQ page).
--
-- 4. Live placeholders in the preloaded guest texts (item 31: {pickup_time}, {return_time}, {address},
--    {map_link}, {licence_years}, {deposit}, {deposit_return}) are filled in on the guest pages, so
--    anon may read those few public business details: company_settings pickup_time, dropoff_time,
--    map_link, driver_min_licence_years, deposit_amount, booking_currency; companies.address.
--    (The same details are in the guest's booking emails and contract already.)
--
-- 5. vehicles.registration_plate becomes optional (item 17: vans ordered but not registered yet).
--    No-op if it is optional already. Screens show "Plate to follow" when it is empty.
--
-- Same rules as before: no new policies (company_settings and vehicles RLS unchanged); anon gets
-- only the columns guest pages need (column grants as in 091). No functions, no service-role key.
--
-- Rollback: supabase/rollback/169_rollback.sql

BEGIN;

ALTER TABLE public.vehicles
  ADD COLUMN child_berths smallint CHECK (child_berths IS NULL OR child_berths BETWEEN 0 AND 10);

ALTER TABLE public.vehicles
  ALTER COLUMN registration_plate DROP NOT NULL;

ALTER TABLE public.company_settings
  ADD COLUMN deposit_return_days smallint CHECK (deposit_return_days IS NULL OR deposit_return_days BETWEEN 0 AND 90),
  ADD COLUMN deposit_return_working_days boolean NOT NULL DEFAULT true,
  ADD COLUMN faq_url text CHECK (faq_url IS NULL OR (faq_url ~* '^https?://[^\s]+$' AND char_length(faq_url) <= 500));

GRANT SELECT (deposit_return_days, deposit_return_working_days, faq_url,
              pickup_time, dropoff_time, map_link, driver_min_licence_years, deposit_amount, booking_currency)
  ON public.company_settings TO anon;
GRANT SELECT (address) ON public.companies TO anon;

COMMIT;
