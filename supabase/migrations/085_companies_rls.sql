-- Migration 085: companies tenant isolation
--
-- Problem (found 2026-12-03, live check): public.companies had RLS OFF and no policies,
-- while anon and authenticated held ALL privileges (SELECT, INSERT, UPDATE, DELETE,
-- TRUNCATE, ...). Anyone with the public anon key could read every company's billing
-- data, change billing fields (subscription_status, purchased_extra_*, over_limit, ...),
-- or delete / truncate companies.
--
-- Who uses this table (checked in code):
--   - Server routes that create/delete companies or change billing (signup, stripe-signup,
--     Stripe webhook, invite, widget) use the service role: not affected by this migration.
--   - Staff pages (logged in) read their own company, and update branding/contact fields
--     (staff/company page) and emergency phones (staff/guest-content page).
--   - The guest emergency page (not logged in) reads the 4 emergency phone numbers.
--
-- Fix:
--   1. RLS on.
--   2. anon: SELECT on public guest-facing columns only (branding + emergency phones),
--      any company (the guest page looks the company up from the booking code).
--   3. authenticated: SELECT own company (all columns); UPDATE own company, branding /
--      contact / emergency columns only. Billing and plan columns stay server-only.
--   4. No INSERT / DELETE / TRUNCATE for anon or authenticated.
--
-- Rollback: supabase/rollback/085_rollback.sql

BEGIN;

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;

-- Table-level REVOKE also clears any column-level grants.
REVOKE ALL ON public.companies FROM anon, authenticated;

-- Guests (not logged in): public, guest-facing columns only.
GRANT SELECT (
  id, name, logo_url, primary_color, secondary_color, accent_color,
  default_language, enabled_languages, contact_phone,
  emergency_accident_phone_primary, emergency_accident_phone_secondary,
  emergency_breakdown_phone_primary, emergency_breakdown_phone_secondary
) ON public.companies TO anon;

CREATE POLICY companies_guest_select ON public.companies
  FOR SELECT TO anon
  USING (true);

-- Staff: read their own company.
GRANT SELECT ON public.companies TO authenticated;

CREATE POLICY companies_staff_select_own ON public.companies
  FOR SELECT TO authenticated
  USING (id = public.current_staff_company_id());

-- Staff: edit their own company's branding / contact / emergency fields only.
GRANT UPDATE (
  name, logo_url, primary_color, secondary_color,
  address, email, registration_id, vat_id,
  emergency_accident_phone_primary, emergency_accident_phone_secondary,
  emergency_breakdown_phone_primary, emergency_breakdown_phone_secondary
) ON public.companies TO authenticated;

CREATE POLICY companies_staff_update_own ON public.companies
  FOR UPDATE TO authenticated
  USING (id = public.current_staff_company_id())
  WITH CHECK (id = public.current_staff_company_id());

COMMIT;
