-- 132: "My lawyer has checked these documents" (lawyer review pack, PR B).
-- A manager records that the company's lawyer checked its published T&Cs and contract templates:
-- when, optionally by whom, and which document versions. Append-only history: the latest row is
-- the current record. When a document is replaced after that, the app shows "changed since your
-- lawyer checked it" by comparing the recorded document ids with the current ones.
-- Who ticked it, when, and which versions are filled in by a trigger, not taken from the client.
-- Tenant isolation: every row carries company_id; staff read their own company's rows, managers
-- add rows for their own company only; nobody can change or delete a row (anon has no access).

BEGIN;

CREATE TABLE public.legal_reviews (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  reviewed_on  date NOT NULL,
  reviewer     text CHECK (reviewer IS NULL OR char_length(reviewer) BETWEEN 1 AND 200),
  documents    jsonb NOT NULL DEFAULT '[]'::jsonb,
  confirmed_by uuid NOT NULL DEFAULT auth.uid(),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX legal_reviews_company_created_idx ON public.legal_reviews (company_id, created_at DESC);

-- Fills in the trusted fields: the signed-in user, the time, and the company's current documents.
-- SECURITY INVOKER: reads legal_documents with the manager's own rights (RLS, own company).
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

CREATE TRIGGER legal_reviews_fill
  BEFORE INSERT ON public.legal_reviews
  FOR EACH ROW EXECUTE FUNCTION public.legal_reviews_fill();

ALTER TABLE public.legal_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legal_reviews FROM anon;
REVOKE UPDATE, DELETE, TRUNCATE ON public.legal_reviews FROM authenticated;
GRANT SELECT, INSERT ON public.legal_reviews TO authenticated;

CREATE POLICY legal_reviews_staff_select ON public.legal_reviews
  FOR SELECT TO authenticated
  USING (company_id = public.current_staff_company_id());

CREATE POLICY legal_reviews_manager_insert ON public.legal_reviews
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_staff_company_id() AND public.current_staff_can_manage());

COMMIT;
