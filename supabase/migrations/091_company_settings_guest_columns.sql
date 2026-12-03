-- Migration 091: company_settings — guests read only guest-facing columns, staff only their own company
--
-- Audit (2026-12-03):
--   - Policy company_settings_guest_select was SELECT TO public USING (true): every logged-in
--     user could read every company's full settings (WhatsApp templates, widget email,
--     extras/prices, payment settings), and anon could read all 50 columns of every company.
--   - anon held INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER (no policy allowed writes,
--     but the grants were not needed).
--
-- Fix:
--   - guest select policy applies to anon only; staff keep company_settings_staff_select
--     (id = current_staff_company_id()).
--   - anon loses all table privileges and gets SELECT on the 18 columns guest pages read.
--   - The booking widget and signup use the service-role server key: unaffected.
--
-- Rollback: supabase/rollback/091_rollback.sql

BEGIN;

DROP POLICY IF EXISTS company_settings_guest_select ON public.company_settings;
CREATE POLICY company_settings_guest_select ON public.company_settings
  FOR SELECT TO anon USING (true);

REVOKE ALL ON public.company_settings FROM anon;
GRANT SELECT (
  id,
  contact_phone,
  contact_whatsapp,
  pickup_info,
  return_info,
  rules_and_tips,
  before_arrival_info,
  included_items,
  faq_items,
  before_return_info,
  important_before_pickup,
  return_nearby_places,
  help_videos,
  guest_content_i18n,
  company_timezone,
  google_review_url,
  default_guest_language,
  guest_languages_order
) ON public.company_settings TO anon;

COMMIT;
