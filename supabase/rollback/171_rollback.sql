-- Rollback for 171_customer_import.sql
-- Drops the index, the length check and the columns 171 added. Note: if any of these columns
-- already existed before 171 (the pre-check shows which), remove that column from the DROP list
-- below before running this. Imported clients themselves stay; only these details are lost.

BEGIN;

DROP INDEX IF EXISTS public.customers_company_source_contact_key;
ALTER TABLE public.customers DROP CONSTRAINT IF EXISTS customers_import_lengths;
ALTER TABLE public.customers
  DROP COLUMN IF EXISTS marketing_opt_in,
  DROP COLUMN IF EXISTS language,
  DROP COLUMN IF EXISTS address,
  DROP COLUMN IF EXISTS notes,
  DROP COLUMN IF EXISTS company_name,
  DROP COLUMN IF EXISTS source_created_at,
  DROP COLUMN IF EXISTS imported_at,
  DROP COLUMN IF EXISTS source_contact_id,
  DROP COLUMN IF EXISTS source_type;

COMMIT;
