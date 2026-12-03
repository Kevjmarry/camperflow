-- Rollback for migration 091: restores the live state before 091
-- (guest select policy TO public USING (true); anon with all table privileges).

BEGIN;

REVOKE SELECT (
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
) ON public.company_settings FROM anon;
GRANT ALL ON public.company_settings TO anon;

DROP POLICY IF EXISTS company_settings_guest_select ON public.company_settings;
CREATE POLICY company_settings_guest_select ON public.company_settings
  FOR SELECT TO public USING (true);

COMMIT;
