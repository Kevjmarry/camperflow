-- 133: lawyer check also records the settings the lawyer saw (follow-up to 132).
-- Each new legal_reviews row gets a snapshot of the company details and the rental settings that
-- appear in contracts and in the review pack. The app compares it with the current values and
-- shows "changed since your lawyer checked" with the names of the settings that changed.
-- Older rows keep settings = NULL (nothing to compare; no warning for them).
-- The trigger stays SECURITY INVOKER: it reads with the manager's own rights (RLS, own company).

BEGIN;

ALTER TABLE public.legal_reviews ADD COLUMN IF NOT EXISTS settings jsonb;

CREATE OR REPLACE FUNCTION public.legal_reviews_fill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  NEW.confirmed_by := auth.uid();
  NEW.created_at := now();
  IF NEW.reviewed_on > current_date + 1 THEN  -- +1: time zones ahead of UTC
    RAISE EXCEPTION 'reviewed_on cannot be in the future' USING ERRCODE = '22007';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id, 'kind', d.kind, 'variant', d.variant, 'locale', d.locale, 'version', d.version, 'title', d.title)
           ORDER BY d.kind, d.variant, d.locale), '[]'::jsonb)
    INTO NEW.documents
    FROM public.legal_documents d
   WHERE d.company_id = NEW.company_id AND d.retired_at IS NULL;
  IF NEW.documents = '[]'::jsonb THEN
    RAISE EXCEPTION 'no published documents to record' USING ERRCODE = 'P0001';
  END IF;
  -- Never taken from the client: the company's current values.
  SELECT jsonb_build_object(
           'name', c.name, 'address', c.address, 'email', c.email,
           'registration_id', c.registration_id, 'vat_id', c.vat_id,
           'pickup_time', s.pickup_time, 'dropoff_time', s.dropoff_time,
           'contract_pickup_place', s.contract_pickup_place,
           'final_payment_due_days', s.final_payment_due_days,
           'driver_min_age', s.driver_min_age, 'driver_max_age', s.driver_max_age,
           'driver_min_licence_years', s.driver_min_licence_years,
           'id_photo_retention_days', s.id_photo_retention_days,
           'contract_signing_mode', s.contract_signing_mode,
           'contract_signing_mode_company', s.contract_signing_mode_company)
    INTO NEW.settings
    FROM public.companies c
    LEFT JOIN public.company_settings s ON s.id = c.id
   WHERE c.id = NEW.company_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.legal_reviews_fill() FROM PUBLIC, anon;

COMMIT;
