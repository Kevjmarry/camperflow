-- Rollback 221: put back company_tz exactly as migration 122 defined it (live definition).
CREATE OR REPLACE FUNCTION public.company_tz(p_company uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = s.company_timezone) THEN s.company_timezone ELSE 'UTC' END
    FROM public.company_settings s WHERE s.id = p_company
$$;
REVOKE ALL ON FUNCTION public.company_tz(uuid) FROM PUBLIC, anon, authenticated;
