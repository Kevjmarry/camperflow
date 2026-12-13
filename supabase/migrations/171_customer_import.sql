-- 171: customer import (CSV), staff → Customers → Import customers.
-- Additive only. New nullable columns on customers (each only if missing):
--   source_type, source_contact_id  where an imported client came from (e.g. 'bookingmood_contacts' + its id)
--   imported_at                     when the import created or completed the client
--   source_created_at               the client's original created date in the old system
--   company_name, notes, address, language   contact details from the file
--   marketing_opt_in                explicit opt-in from the file; NULL = not given. Imported clients
--                                   without it get no offer emails (offer route).
-- A unique index on (company_id, source_type, source_contact_id) makes a re-import of the same file
-- update clients instead of duplicating them. RLS is unchanged (same row, same company).
-- No service-role key.

BEGIN;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS source_type text,
  ADD COLUMN IF NOT EXISTS source_contact_id text,
  ADD COLUMN IF NOT EXISTS imported_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS company_name text,
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS address text,
  ADD COLUMN IF NOT EXISTS language text,
  ADD COLUMN IF NOT EXISTS marketing_opt_in boolean;

ALTER TABLE public.customers DROP CONSTRAINT IF EXISTS customers_import_lengths;
ALTER TABLE public.customers
  ADD CONSTRAINT customers_import_lengths CHECK (
        (source_type IS NULL OR char_length(source_type) <= 40)
    AND (source_contact_id IS NULL OR char_length(source_contact_id) <= 100)
    AND (company_name IS NULL OR char_length(company_name) <= 200)
    AND (notes IS NULL OR char_length(notes) <= 2000)
    AND (address IS NULL OR char_length(address) <= 500)
    AND (language IS NULL OR char_length(language) <= 20)
  ) NOT VALID;

CREATE UNIQUE INDEX IF NOT EXISTS customers_company_source_contact_key
  ON public.customers (company_id, source_type, source_contact_id)
  WHERE source_contact_id IS NOT NULL;

COMMIT;
