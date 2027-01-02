-- 254: set-up tick, step 3 (Kevin 2027-01-02). 251 hid the set-up pages and 253 tightened the
-- tables; these SECURITY DEFINER functions did their own "is a manager" check and so skipped both.
-- Each is the live definition (pg_get_functiondef, 2027-01-02) with only the check changed to
-- set-up rights: current_staff_can_setup() = active AND (admin OR (can_manage AND can_setup)).
--
--   * webmaster_manager_company(): the website-setup link (create / revoke / list).
--   * publish_terms_version, publish_contract_template, delete_legal_version, retire_legal_version.
--   * set_company_connect: the card-payment (Stripe Connect) account of the company.
--   * demo_set_addons: the demo companies' plan switch.
--   * current_user_can_manage_staff(): also requires an active profile.
-- CREATE OR REPLACE keeps owner and grants. Daily functions (contracts of a booking, deposits,
-- jobs, time off, clients) stay manager-level on purpose.
-- Rollback: supabase/rollback/254_rollback.sql

BEGIN;

-- The helper behind create_webmaster_link / revoke_webmaster_link / list_webmaster_links (unchanged).
CREATE OR REPLACE FUNCTION public.webmaster_manager_company()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT sp.company_id
    FROM public.staff_profiles sp
   WHERE sp.auth_user_id = auth.uid()
     AND sp.active IS TRUE
     AND (sp.role = 'admin' OR (sp.can_manage = true AND sp.can_setup = true)) /* [254] set-up rights */
   LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION public.publish_terms_version(p_locale text, p_title text, p_storage_path text, p_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
  v_version integer;
  v_id      uuid;
BEGIN
  IF v_company IS NULL OR NOT coalesce(public.current_staff_can_setup(), false) /* [254] */ THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR char_length(btrim(coalesce(p_title, ''))) NOT BETWEEN 1 AND 200
     OR coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$'
     OR p_storage_path IS DISTINCT FROM format('%s/terms/%s/%s.pdf', v_company, p_locale, p_sha256) THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects o
                  WHERE o.bucket_id = 'legal-documents' AND o.name = p_storage_path) THEN
    RAISE EXCEPTION 'file_missing' USING ERRCODE = '22023';
  END IF;

  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':terms:' || p_locale, 105));

  -- Same file as the current version: nothing to publish.
  SELECT d.id, d.version INTO v_id, v_version
    FROM public.legal_documents d
   WHERE d.company_id = v_company AND d.kind = 'terms' AND d.locale = p_locale
     AND d.retired_at IS NULL AND d.sha256 = p_sha256;
  IF FOUND THEN
    RETURN jsonb_build_object('id', v_id, 'version', v_version, 'unchanged', true);
  END IF;

  SELECT coalesce(max(d.version), 0) + 1 INTO v_version
    FROM public.legal_documents d
   WHERE d.company_id = v_company AND d.kind = 'terms' AND d.locale = p_locale;

  UPDATE public.legal_documents
     SET retired_at = now()
   WHERE company_id = v_company AND kind = 'terms' AND locale = p_locale AND retired_at IS NULL;

  INSERT INTO public.legal_documents (company_id, kind, locale, version, title, storage_path, sha256, created_by)
  VALUES (v_company, 'terms', p_locale, v_version, btrim(p_title), p_storage_path, p_sha256, v_profile)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id, 'version', v_version, 'unchanged', false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.publish_contract_template(p_variant text, p_locale text, p_title text, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
  v_sha     text;
  v_version integer;
  v_id      uuid;
BEGIN
  IF v_company IS NULL OR NOT coalesce(public.current_staff_can_setup(), false) /* [254] */ THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_variant, '') NOT IN ('individual', 'company')
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR char_length(btrim(coalesce(p_title, ''))) NOT BETWEEN 1 AND 200
     OR char_length(coalesce(p_body, '')) NOT BETWEEN 100 AND 200000
     OR position('{{signature:renter}}' IN p_body) = 0
     OR position('{{signature:staff}}' IN p_body) = 0 THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  v_sha := encode(sha256(convert_to(p_body, 'UTF8')), 'hex');
  SELECT profile_id INTO v_profile FROM public.staff_profiles WHERE auth_user_id = auth.uid();

  PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':contract:' || p_variant || ':' || p_locale, 107));

  SELECT d.id, d.version INTO v_id, v_version
    FROM public.legal_documents d
   WHERE d.company_id = v_company AND d.kind = 'contract' AND d.variant = p_variant
     AND d.locale = p_locale AND d.retired_at IS NULL AND d.sha256 = v_sha;
  IF FOUND THEN
    RETURN jsonb_build_object('id', v_id, 'version', v_version, 'unchanged', true);
  END IF;

  SELECT coalesce(max(d.version), 0) + 1 INTO v_version
    FROM public.legal_documents d
   WHERE d.company_id = v_company AND d.kind = 'contract' AND d.variant = p_variant AND d.locale = p_locale;

  UPDATE public.legal_documents
     SET retired_at = now()
   WHERE company_id = v_company AND kind = 'contract' AND variant = p_variant
     AND locale = p_locale AND retired_at IS NULL;

  INSERT INTO public.legal_documents (company_id, kind, variant, locale, version, title, template_body, sha256, created_by)
  VALUES (v_company, 'contract', p_variant, p_locale, v_version, btrim(p_title), p_body, v_sha, v_profile)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id, 'version', v_version, 'unchanged', false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_legal_version(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_company uuid := public.current_staff_company_id();
  d         public.legal_documents;
  prev      public.legal_documents;
  v_version integer;
  v_new     uuid;
BEGIN
  IF v_company IS NULL OR NOT coalesce(public.current_staff_can_setup(), false) /* [254] */ THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO d FROM public.legal_documents WHERE id = p_id AND company_id = v_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;

  IF d.kind = 'terms' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':terms:' || d.locale, 105));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':contract:' || d.variant || ':' || d.locale, 107));
  END IF;

  IF EXISTS (SELECT 1 FROM public.terms_acceptances a WHERE a.legal_document_id = d.id)
     OR EXISTS (SELECT 1 FROM public.contracts c WHERE c.legal_document_id = d.id) THEN
    RAISE EXCEPTION 'in_use' USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.legal_documents WHERE id = d.id;

  IF d.retired_at IS NULL THEN
    SELECT * INTO prev FROM public.legal_documents p
     WHERE p.company_id = v_company AND p.kind = d.kind AND coalesce(p.variant, '') = coalesce(d.variant, '')
       AND p.locale = d.locale
     ORDER BY p.version DESC LIMIT 1;
    IF FOUND THEN
      SELECT coalesce(max(p.version), 0) + 1 INTO v_version FROM public.legal_documents p
       WHERE p.company_id = v_company AND p.kind = d.kind AND coalesce(p.variant, '') = coalesce(d.variant, '')
         AND p.locale = d.locale;
      INSERT INTO public.legal_documents (company_id, kind, variant, locale, version, title, storage_path, template_body, sha256, created_by)
      VALUES (v_company, prev.kind, prev.variant, prev.locale, v_version, prev.title, prev.storage_path, prev.template_body, prev.sha256,
              (SELECT sp.profile_id FROM public.staff_profiles sp WHERE sp.auth_user_id = auth.uid()))
      RETURNING id INTO v_new;
      RETURN jsonb_build_object('deleted', true, 'restored_id', v_new, 'restored_version', v_version);
    END IF;
  END IF;
  RETURN jsonb_build_object('deleted', true, 'restored_id', NULL, 'restored_version', NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION public.retire_legal_version(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_company uuid := public.current_staff_company_id();
BEGIN
  IF v_company IS NULL OR NOT coalesce(public.current_staff_can_setup(), false) /* [254] */ THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  UPDATE public.legal_documents SET retired_at = now()
   WHERE id = p_id AND company_id = v_company AND retired_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('retired', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_company_connect(p_account_id text, p_status text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_staff record;
BEGIN
  SELECT * INTO v_staff FROM public.payment_staff();
  IF v_staff.company_id IS NULL OR NOT v_staff.manager OR NOT coalesce(public.current_staff_can_setup(), false) /* [254] */ THEN RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('none', 'pending', 'active') THEN RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023'; END IF;
  IF p_account_id IS NOT NULL AND p_account_id !~ '^acct_[A-Za-z0-9]{6,64}$' THEN RAISE EXCEPTION 'bad_account' USING ERRCODE = '22023'; END IF;
  UPDATE public.companies SET
    stripe_connect_account_id = CASE WHEN p_status = 'none' THEN NULL ELSE p_account_id END,
    stripe_connect_status = p_status
  WHERE id = v_staff.company_id;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.demo_set_addons(p_online_booking boolean, p_digital_contracts boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_company uuid := public.current_staff_company_id();
BEGIN
  IF v_company IS NULL
     OR v_company NOT IN ('aa8c5a35-8c06-4dee-8c13-7b3523f549d2'::uuid, 'e2eb0000-0000-4000-8000-00000000000b'::uuid)
     OR NOT coalesce(public.current_staff_can_setup(), false) /* [254] */ THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_online_booking IS NULL OR p_digital_contracts IS NULL THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.company_addons (company_id, addon_key, enabled, included_in_plan, activated_at, trial_ends_at)
  VALUES (v_company, 'online_booking', p_online_booking, true, now(), NULL),
         (v_company, 'digital_contracts', p_digital_contracts, true, now(), NULL)
  ON CONFLICT (company_id, addon_key)
  DO UPDATE SET enabled = EXCLUDED.enabled, trial_ends_at = NULL;

  RETURN jsonb_build_object('online_booking', p_online_booking, 'digital_contracts', p_digital_contracts);
END;
$function$;

-- Team rights: a switched-off person no longer counts (the other helpers got this in 226).
CREATE OR REPLACE FUNCTION public.current_user_can_manage_staff()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (
      select (role = 'admin') or (can_manage = true)
      from public.staff_profiles
      where auth_user_id = auth.uid()
        and active is true /* [254] */
      limit 1
    ),
    false
  )
$function$;

COMMIT;
