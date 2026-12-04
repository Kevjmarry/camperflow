-- Migration 105: T&C acceptance for booking requests (digital booking flow, Phase 1)
--
-- 1. legal_documents: one row per published T&C version, per company and language. A published
--    version never changes (trigger); the only change allowed is retiring it once, which happens
--    when a newer version of the same language is published. Staff read their own company's rows;
--    nobody writes directly (only publish_terms_version) and nobody deletes.
-- 2. terms_acceptances: one row per booking request that accepted terms (version, SHA-256 of the
--    PDF, time, IP, browser, when the PDF was emailed). Staff read their own company's rows;
--    nobody writes directly (only submit_booking_request / mark_terms_emailed).
-- 3. Storage bucket legal-documents (public: T&C are public documents). Managers upload into
--    their own company's folder only; no update or delete, so a file can never be swapped.
--    Path: {company_id}/terms/{locale}/{sha256}.pdf
-- 4. Functions:
--    - publish_terms_version(locale, title, path, sha256): managers, own company only.
--    - get_widget_terms(company, locale): anon; the current version in the guest's language,
--      else the company's default language, else the newest.
--    - submit_booking_request: + p_terms_document_id, p_ip, p_user_agent. When the company has
--      published terms, a request must carry the current version, or it is refused
--      ('terms_required' / 'terms_outdated'). Companies without terms work as before.
--    - mark_terms_emailed(request, token, message_id): anon, needs the request's secret token,
--      only within 15 minutes of the request.
--
-- Rollback: supabase/rollback/105_rollback.sql

BEGIN;

-- ── 1. legal_documents ───────────────────────────────────────────────────────
CREATE TABLE public.legal_documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('terms')),
  locale        text NOT NULL CHECK (locale IN ('en', 'de', 'sk', 'pl', 'cs')),
  version       integer NOT NULL CHECK (version > 0),
  title         text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  storage_path  text NOT NULL,
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  published_at  timestamptz NOT NULL DEFAULT now(),
  retired_at    timestamptz,
  created_by    uuid REFERENCES public.staff_profiles(profile_id) ON DELETE SET NULL,
  UNIQUE (company_id, kind, locale, version)
);

-- At most one current version per company, kind and language.
CREATE UNIQUE INDEX legal_documents_one_current
  ON public.legal_documents (company_id, kind, locale) WHERE retired_at IS NULL;

ALTER TABLE public.legal_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff read own company legal documents"
  ON public.legal_documents FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE OR REPLACE FUNCTION public.legal_documents_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.retired_at IS NOT NULL
     OR NEW.retired_at IS NULL
     OR (to_jsonb(NEW) - 'retired_at') IS DISTINCT FROM (to_jsonb(OLD) - 'retired_at') THEN
    RAISE EXCEPTION 'A published legal document cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_legal_documents_immutable
  BEFORE UPDATE ON public.legal_documents
  FOR EACH ROW EXECUTE FUNCTION public.legal_documents_immutable();

-- ── 2. terms_acceptances ─────────────────────────────────────────────────────
CREATE TABLE public.terms_acceptances (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  booking_request_id uuid REFERENCES public.booking_requests(id) ON DELETE SET NULL,
  legal_document_id  uuid NOT NULL REFERENCES public.legal_documents(id) ON DELETE RESTRICT,
  document_sha256    text NOT NULL,
  guest_email        text NOT NULL,
  guest_name         text NOT NULL,
  locale             text NOT NULL,
  accepted_at        timestamptz NOT NULL DEFAULT now(),
  ip                 text CHECK (ip IS NULL OR char_length(ip) <= 100),
  user_agent         text CHECK (user_agent IS NULL OR char_length(user_agent) <= 500),
  emailed_at         timestamptz,
  email_message_id   text CHECK (email_message_id IS NULL OR char_length(email_message_id) <= 200)
);

CREATE INDEX terms_acceptances_request ON public.terms_acceptances (booking_request_id);
CREATE INDEX terms_acceptances_company ON public.terms_acceptances (company_id, accepted_at DESC);

ALTER TABLE public.terms_acceptances ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff read own company terms acceptances"
  ON public.terms_acceptances FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

-- ── 3. Storage: legal-documents ──────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('legal-documents', 'legal-documents', true, 10485760, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Managers upload own company legal documents"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'legal-documents'
    AND (storage.foldername(name))[1] = public.current_staff_company_id()::text
    AND public.current_staff_can_manage()
  );

-- ── 4a. publish_terms_version ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.publish_terms_version(
  p_locale       text,
  p_title        text,
  p_storage_path text,
  p_sha256       text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.current_staff_company_id();
  v_profile uuid;
  v_version integer;
  v_id      uuid;
BEGIN
  IF v_company IS NULL OR NOT public.current_staff_can_manage() THEN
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
$$;
REVOKE ALL ON FUNCTION public.publish_terms_version(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_terms_version(text, text, text, text) TO authenticated;

-- ── 4b. get_widget_terms ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_widget_terms(p_company_id uuid, p_locale text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('id', d.id, 'version', d.version, 'locale', d.locale,
                            'title', d.title, 'storage_path', d.storage_path)
    FROM public.legal_documents d
    JOIN public.company_settings cs ON cs.id = d.company_id AND cs.widget_public_enabled = true
    LEFT JOIN public.companies c ON c.id = d.company_id
   WHERE d.company_id = p_company_id AND d.kind = 'terms' AND d.retired_at IS NULL
   ORDER BY (d.locale = p_locale) DESC, (d.locale = c.default_language) DESC, d.published_at DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.get_widget_terms(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_terms(uuid, text) TO anon, authenticated;

-- ── 4c. submit_booking_request (101 + terms) ─────────────────────────────────
-- New parameters change the signature, so the 101 version is dropped first.
DROP FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text);

CREATE FUNCTION public.submit_booking_request(
  p_company_id        uuid,
  p_vehicle_id        uuid,
  p_pickup_date       date,
  p_return_date       date,
  p_guest_name        text,
  p_guest_email       text,
  p_guest_phone       text  DEFAULT NULL,
  p_message           text  DEFAULT NULL,
  p_locale            text  DEFAULT 'en',
  p_extras            jsonb DEFAULT '{}'::jsonb,
  p_package_id        uuid  DEFAULT NULL,
  p_estimated_total   numeric DEFAULT NULL,
  p_source            text  DEFAULT NULL,
  p_terms_document_id uuid  DEFAULT NULL,
  p_ip                text  DEFAULT NULL,
  p_user_agent        text  DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings record;
  v_terms    record;
  v_terms_id uuid;
  v_tz       text;
  v_today    date;
  v_email    text := lower(btrim(coalesce(p_guest_email, '')));
  v_name     text := btrim(coalesce(p_guest_name, ''));
  v_phone    text := nullif(btrim(coalesce(p_guest_phone, '')), '');
  v_message  text := nullif(btrim(coalesce(p_message, '')), '');
  v_id       uuid;
  v_token    uuid;
BEGIN
  SELECT cs.booking_requests_enabled, cs.widget_public_enabled, cs.widget_vehicle_ids,
         cs.company_timezone, cs.booking_currency
    INTO v_settings
    FROM public.company_settings cs
   WHERE cs.id = p_company_id;

  IF NOT FOUND OR NOT v_settings.booking_requests_enabled OR NOT v_settings.widget_public_enabled
     OR NOT public.company_has_addon(p_company_id, 'online_booking') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.vehicles v
     WHERE v.id = p_vehicle_id AND v.company_id = p_company_id
       AND (v_settings.widget_vehicle_ids IS NULL
            OR cardinality(v_settings.widget_vehicle_ids) = 0
            OR v.id = ANY (v_settings.widget_vehicle_ids))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_vehicle');
  END IF;

  -- Input
  v_tz := coalesce(nullif(v_settings.company_timezone, ''), 'UTC');
  BEGIN
    v_today := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN others THEN
    v_today := (now() AT TIME ZONE 'UTC')::date;
    v_tz := 'UTC';
  END;

  IF p_pickup_date IS NULL OR p_return_date IS NULL
     OR p_return_date <= p_pickup_date
     OR p_pickup_date < v_today
     OR p_return_date - p_pickup_date > 365 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_dates');
  END IF;

  IF char_length(v_name) NOT BETWEEN 1 AND 200
     OR char_length(v_email) > 254 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
     OR char_length(coalesce(v_phone, '')) > 50
     OR char_length(coalesce(v_message, '')) > 2000
     OR coalesce(p_locale, '') NOT IN ('en', 'de', 'sk', 'pl', 'cs')
     OR p_extras IS NULL OR jsonb_typeof(p_extras) <> 'object' OR char_length(p_extras::text) > 2000
     OR (p_estimated_total IS NOT NULL AND (p_estimated_total < 0 OR p_estimated_total > 99999999))
  THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  IF p_package_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.booking_charges c
     WHERE c.id = p_package_id AND c.company_id = p_company_id AND c.kind = 'package' AND c.active
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;

  -- Terms (105): once the company has published terms, the request must accept a current version.
  IF EXISTS (SELECT 1 FROM public.legal_documents d
              WHERE d.company_id = p_company_id AND d.kind = 'terms' AND d.retired_at IS NULL) THEN
    IF p_terms_document_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_required');
    END IF;
    SELECT d.id, d.sha256, d.version, d.locale, d.title, d.storage_path
      INTO v_terms
      FROM public.legal_documents d
     WHERE d.id = p_terms_document_id AND d.company_id = p_company_id
       AND d.kind = 'terms' AND d.retired_at IS NULL;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'terms_outdated');
    END IF;
    v_terms_id := v_terms.id;
  END IF;

  -- One request at a time per vehicle while we check and insert.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_vehicle_id::text, 97));

  -- Stale pending requests stop holding dates.
  UPDATE public.booking_requests
     SET status = 'expired', updated_at = now()
   WHERE vehicle_id = p_vehicle_id AND status = 'pending' AND expires_at <= now();

  -- Spam limits.
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.status = 'pending'
         AND lower(r.guest_email) = v_email) >= 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;
  IF (SELECT count(*) FROM public.booking_requests r
       WHERE r.company_id = p_company_id AND r.created_at > now() - interval '1 hour') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  -- Dates free? Bookings: pickup day up to (not including) the return day.
  -- Vehicle blocks: every day they touch.
  IF EXISTS (
    SELECT 1 FROM public.bookings b
     WHERE b.company_id = p_company_id AND b.vehicle_id = p_vehicle_id
       AND b.status <> 'cancelled'
       AND daterange((b.pickup_at AT TIME ZONE v_tz)::date,
                     greatest((b.return_at AT TIME ZONE v_tz)::date, (b.pickup_at AT TIME ZONE v_tz)::date + 1), '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.vehicle_blocks k
     WHERE k.company_id = p_company_id AND k.vehicle_id = p_vehicle_id
       AND daterange((k.start_at AT TIME ZONE v_tz)::date,
                     ((k.end_at - interval '1 microsecond') AT TIME ZONE v_tz)::date + 1, '[)')
           && daterange(p_pickup_date, p_return_date, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.booking_requests r
     WHERE r.vehicle_id = p_vehicle_id AND r.status IN ('pending', 'confirmed')
       AND daterange(r.pickup_date, r.return_date, '[)') && daterange(p_pickup_date, p_return_date, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
  END IF;

  INSERT INTO public.booking_requests (
    company_id, vehicle_id, pickup_date, return_date, guest_name, guest_email, guest_phone,
    message, locale, extras, package_id, estimated_total, currency, source
  ) VALUES (
    p_company_id, p_vehicle_id, p_pickup_date, p_return_date, v_name, v_email, v_phone,
    v_message, p_locale, p_extras, p_package_id, round(p_estimated_total, 2),
    CASE WHEN p_estimated_total IS NULL THEN NULL ELSE v_settings.booking_currency END,
    left(nullif(btrim(coalesce(p_source, '')), ''), 500)
  )
  RETURNING id, notify_token INTO v_id, v_token;

  IF v_terms_id IS NOT NULL THEN
    INSERT INTO public.terms_acceptances (
      company_id, booking_request_id, legal_document_id, document_sha256,
      guest_email, guest_name, locale, ip, user_agent
    ) VALUES (
      p_company_id, v_id, v_terms.id, v_terms.sha256, v_email, v_name, p_locale,
      left(nullif(btrim(coalesce(p_ip, '')), ''), 100),
      left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500)
    );
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token,
      'terms', jsonb_build_object('id', v_terms.id, 'version', v_terms.version, 'locale', v_terms.locale,
                                  'title', v_terms.title, 'storage_path', v_terms.storage_path));
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'token', v_token);
EXCEPTION
  WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'dates_taken');
END;
$$;
REVOKE ALL ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text, uuid, text, text) TO anon, authenticated;

-- ── 4d. mark_terms_emailed ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.mark_terms_emailed(p_request_id uuid, p_token uuid, p_message_id text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.terms_acceptances a
     SET emailed_at = now(),
         email_message_id = left(nullif(btrim(coalesce(p_message_id, '')), ''), 200)
    FROM public.booking_requests r
   WHERE a.booking_request_id = r.id
     AND r.id = p_request_id AND r.notify_token = p_token
     AND r.created_at > now() - interval '15 minutes'
     AND a.emailed_at IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_terms_emailed(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_terms_emailed(uuid, uuid, text) TO anon, authenticated;

COMMIT;
