-- Rollback for migration 198: removes the privacy-policy link (nothing existing was changed).
BEGIN;
DROP FUNCTION IF EXISTS public.get_widget_privacy_url(uuid, text);
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_privacy_policy_urls_check;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS privacy_policy_urls;
DROP FUNCTION IF EXISTS public.valid_privacy_policy_urls(jsonb);
COMMIT;
