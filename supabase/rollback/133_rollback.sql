-- Rollback for migration 133: restores the 132 trigger function (live definition) and drops the
-- settings column. The settings snapshots of lawyer checks recorded after 133 are lost.

BEGIN;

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
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.legal_reviews_fill() FROM PUBLIC, anon;

ALTER TABLE public.legal_reviews DROP COLUMN IF EXISTS settings;

COMMIT;
