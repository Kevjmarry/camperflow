-- 198: Privacy-policy link next to the T&C checkbox in the booking widget (Epic audit 2026-12-20).
--
-- company_settings.privacy_policy_urls = { "<language>": "https://…" }, set by managers on
-- Terms & conditions. The widget (anon) reads only the one link for the guest's language through
-- get_widget_privacy_url: the column itself is not granted to anon (091).
-- Order: the guest's language, else the company's default language, else any.
--
-- Rollback: supabase/rollback/198_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS privacy_policy_urls jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.valid_privacy_policy_urls(p jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p IS NOT NULL AND jsonb_typeof(p) = 'object' AND NOT EXISTS (
    SELECT 1 FROM jsonb_each(p) e
     WHERE e.key !~ '^[a-z]{2}$'
        OR jsonb_typeof(e.value) <> 'string'
        OR length(e.value #>> '{}') > 500
        OR (e.value #>> '{}') !~ '^https://[^[:space:]]+$'
  )
$$;

ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_privacy_policy_urls_check;
ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_privacy_policy_urls_check CHECK (public.valid_privacy_policy_urls(privacy_policy_urls));

CREATE OR REPLACE FUNCTION public.get_widget_privacy_url(p_company_id uuid, p_locale text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(
           cs.privacy_policy_urls ->> lower(left(coalesce(p_locale, ''), 2)),
           cs.privacy_policy_urls ->> lower(coalesce(c.default_language, '')),
           (SELECT e.value #>> '{}' FROM jsonb_each(cs.privacy_policy_urls) e ORDER BY e.key LIMIT 1))
    FROM public.company_settings cs
    LEFT JOIN public.companies c ON c.id = cs.id
   WHERE cs.id = p_company_id AND cs.widget_public_enabled = true
$$;
REVOKE ALL ON FUNCTION public.get_widget_privacy_url(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_privacy_url(uuid, text) TO anon, authenticated;

COMMIT;
