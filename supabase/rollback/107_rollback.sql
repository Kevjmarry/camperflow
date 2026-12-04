-- Rollback for migration 107 (digital rental contracts).
-- Everything 107 created is new, so this drops it and puts legal_documents back to its 105 shape.
-- Contract templates (legal_documents rows of kind 'contract') are deleted.
-- The booking-documents bucket is removed only when it is empty (Supabase does not allow deleting
-- stored files with SQL; empty it in the Storage dashboard first if needed).

BEGIN;

-- 5. Functions
DROP FUNCTION IF EXISTS public.log_contract_event(uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.void_contract(uuid, text);
DROP FUNCTION IF EXISTS public.sign_contract(uuid, jsonb, text, text, text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.save_contract_draft(uuid, jsonb);
DROP FUNCTION IF EXISTS public.start_contract(uuid, text, text);

-- 4. Defaults
DROP INDEX IF EXISTS public.booking_charges_one_contract_role;
ALTER TABLE public.booking_charges  DROP COLUMN IF EXISTS contract_role;
ALTER TABLE public.vehicles         DROP COLUMN IF EXISTS starlink_data_limit,
                                    DROP COLUMN IF EXISTS has_gps;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS contract_return_time,
                                    DROP COLUMN IF EXISTS contract_pickup_time,
                                    DROP COLUMN IF EXISTS contract_pickup_place;

-- 3. Storage
DROP POLICY IF EXISTS "Staff upload own company booking documents" ON storage.objects;
DROP POLICY IF EXISTS "Staff read own company booking documents" ON storage.objects;
DELETE FROM storage.buckets b
 WHERE b.id = 'booking-documents'
   AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'booking-documents');

-- 2. Contracts
DROP TABLE IF EXISTS public.contract_events;
DROP TABLE IF EXISTS public.contract_signatures;
DROP TABLE IF EXISTS public.contracts;
DROP FUNCTION IF EXISTS public.contract_records_append_only();
DROP FUNCTION IF EXISTS public.contracts_lock();

-- 1. legal_documents back to 105
DROP FUNCTION IF EXISTS public.publish_contract_template(text, text, text, text);
DELETE FROM public.legal_documents WHERE kind = 'contract';

DROP INDEX IF EXISTS public.legal_documents_one_current;
CREATE UNIQUE INDEX legal_documents_one_current
  ON public.legal_documents (company_id, kind, locale) WHERE retired_at IS NULL;

DROP INDEX IF EXISTS public.legal_documents_version_unique;
ALTER TABLE public.legal_documents
  ADD CONSTRAINT legal_documents_company_id_kind_locale_version_key UNIQUE (company_id, kind, locale, version);

ALTER TABLE public.legal_documents DROP CONSTRAINT IF EXISTS legal_documents_kind_shape;
ALTER TABLE public.legal_documents DROP CONSTRAINT IF EXISTS legal_documents_kind_check;
ALTER TABLE public.legal_documents ADD CONSTRAINT legal_documents_kind_check CHECK (kind IN ('terms'));

ALTER TABLE public.legal_documents
  ALTER COLUMN storage_path SET NOT NULL,
  DROP COLUMN IF EXISTS template_body,
  DROP COLUMN IF EXISTS variant;

COMMIT;
