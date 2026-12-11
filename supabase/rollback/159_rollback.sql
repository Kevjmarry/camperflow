-- Rollback for migration 159 (webmaster links). Nothing existed before 159: drop what it added.
-- company_settings.attribution_enabled (158) is left as it is.

BEGIN;

DROP FUNCTION IF EXISTS public.set_webmaster_attribution(text, boolean);
DROP FUNCTION IF EXISTS public.get_webmaster_setup(text);
DROP FUNCTION IF EXISTS public.revoke_webmaster_link(uuid);
DROP FUNCTION IF EXISTS public.list_webmaster_links();
DROP FUNCTION IF EXISTS public.create_webmaster_link();
DROP FUNCTION IF EXISTS public.webmaster_link_for(text);
DROP FUNCTION IF EXISTS public.webmaster_manager_company();
DROP TABLE IF EXISTS public.webmaster_links;

COMMIT;
