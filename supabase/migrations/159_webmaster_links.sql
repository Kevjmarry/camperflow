-- Migration 159: webmaster links (setup guide → "Send to my webmaster").
-- A manager creates a secret link for the company's web person. The link opens a public page with
-- only the website setup: the embed-code builder (company id, name, colour, widget vans) and one
-- switch, source tracking (158). No bookings, guests, prices or other settings.
-- The link works 14 days, can be cancelled, and belongs to one company. Only a SHA-256 hash of the
-- token is stored, so a link is shown once when it is made. The table has no policies: it is read
-- and written only through the functions below, each checking the caller's company or the token.
-- Rollback: supabase/rollback/159_rollback.sql

BEGIN;

CREATE TABLE IF NOT EXISTS public.webmaster_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '14 days',
  revoked_at   timestamptz,
  last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS webmaster_links_company_idx ON public.webmaster_links (company_id);

ALTER TABLE public.webmaster_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.webmaster_links FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.webmaster_links IS
  'Secret links to the website-setup page for a company''s web person (159). Token stored as SHA-256 only.';

-- The signed-in manager's company, or NULL (admin role or can_manage, as in the app).
CREATE OR REPLACE FUNCTION public.webmaster_manager_company()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT sp.company_id
    FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid()
     AND (sp.role = 'admin' OR sp.can_manage = true)
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.webmaster_manager_company() FROM PUBLIC, anon, authenticated;

-- The live link for a token, or no row.
CREATE OR REPLACE FUNCTION public.webmaster_link_for(p_token text)
RETURNS public.webmaster_links
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT l.*
    FROM public.webmaster_links l
   WHERE p_token ~ '^[0-9a-f]{64}$'
     AND l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     AND l.revoked_at IS NULL
     AND l.expires_at > now()
$$;
REVOKE ALL ON FUNCTION public.webmaster_link_for(text) FROM PUBLIC, anon, authenticated;

-- Manager: make a link. Online booking add-on only; at most 5 live links per company.
CREATE OR REPLACE FUNCTION public.create_webmaster_link()
RETURNS TABLE (token text, expires_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.webmaster_manager_company();
  v_token   text;
  v_expires timestamptz;
BEGIN
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT public.company_has_addon(v_company, 'online_booking') THEN
    RAISE EXCEPTION 'online_booking add-on required' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.webmaster_links l
       WHERE l.company_id = v_company AND l.revoked_at IS NULL AND l.expires_at > now()) >= 5 THEN
    RAISE EXCEPTION 'too many live links' USING ERRCODE = 'P0001';
  END IF;

  -- 64 hex characters from two random UUIDs (244 random bits).
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO public.webmaster_links (company_id, token_hash, created_by)
  VALUES (v_company, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), auth.uid())
  RETURNING webmaster_links.expires_at INTO v_expires;

  RETURN QUERY SELECT v_token, v_expires;
END;
$$;
REVOKE ALL ON FUNCTION public.create_webmaster_link() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_webmaster_link() TO authenticated;

-- Manager: the company's live links (never the token).
CREATE OR REPLACE FUNCTION public.list_webmaster_links()
RETURNS TABLE (id uuid, created_at timestamptz, expires_at timestamptz, last_used_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT l.id, l.created_at, l.expires_at, l.last_used_at
    FROM public.webmaster_links l
   WHERE l.company_id = public.webmaster_manager_company()
     AND l.revoked_at IS NULL
     AND l.expires_at > now()
   ORDER BY l.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.list_webmaster_links() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_webmaster_links() TO authenticated;

-- Manager: cancel one of the company's links.
CREATE OR REPLACE FUNCTION public.revoke_webmaster_link(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.webmaster_manager_company();
BEGIN
  IF v_company IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.webmaster_links SET revoked_at = now()
   WHERE id = p_id AND company_id = v_company AND revoked_at IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_webmaster_link(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_webmaster_link(uuid) TO authenticated;

-- Webmaster page: what the website setup needs, for a live token only. NULL when the link is
-- unknown, expired or cancelled, or the company no longer has the add-on.
CREATE OR REPLACE FUNCTION public.get_webmaster_setup(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link public.webmaster_links;
  v_out  jsonb;
BEGIN
  v_link := public.webmaster_link_for(p_token);
  IF v_link.id IS NULL OR NOT public.company_has_addon(v_link.company_id, 'online_booking') THEN
    RETURN NULL;
  END IF;

  UPDATE public.webmaster_links SET last_used_at = now() WHERE id = v_link.id;

  SELECT jsonb_build_object(
           'company_id', c.id,
           'company_name', c.name,
           'brand_color', c.primary_color,
           'widget_enabled', coalesce(cs.widget_public_enabled, false),
           'attribution_enabled', coalesce(cs.attribution_enabled, false),
           'expires_at', v_link.expires_at,
           'vehicles', coalesce((
             SELECT jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name) ORDER BY v.name)
               FROM public.vehicles v
              WHERE v.company_id = c.id
                AND (cs.widget_vehicle_ids IS NULL OR cardinality(cs.widget_vehicle_ids) = 0 OR v.id = ANY (cs.widget_vehicle_ids))
           ), '[]'::jsonb))
    INTO v_out
    FROM public.companies c
    LEFT JOIN public.company_settings cs ON cs.id = c.id
   WHERE c.id = v_link.company_id;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.get_webmaster_setup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_webmaster_setup(text) TO anon, authenticated;

-- Webmaster page: the one switch, source tracking (158), for a live token only.
CREATE OR REPLACE FUNCTION public.set_webmaster_attribution(p_token text, p_on boolean)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link public.webmaster_links;
BEGIN
  v_link := public.webmaster_link_for(p_token);
  IF p_on IS NULL OR v_link.id IS NULL OR NOT public.company_has_addon(v_link.company_id, 'online_booking') THEN
    RETURN false;
  END IF;
  UPDATE public.webmaster_links SET last_used_at = now() WHERE id = v_link.id;
  UPDATE public.company_settings SET attribution_enabled = p_on WHERE id = v_link.company_id;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.set_webmaster_attribution(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_webmaster_attribution(text, boolean) TO anon, authenticated;

COMMIT;
