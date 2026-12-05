-- Rollback for migration 128 (extras catalogue catch-up).
--
-- 128 changes no structure: it only copies a company's own JSON extras into public.extras with
-- the same ids. Removing those rows would unlink their prices and contract codes, and the
-- table → JSON sync trigger (112) would then also drop them from the JSON list. So there is
-- normally nothing to roll back.
-- If a copied row must go, delete it by company and id (the pre-check lists them), e.g.:
--   DELETE FROM public.extras WHERE company_id = '<company uuid>' AND id = '<extra id>';
SELECT 1;
