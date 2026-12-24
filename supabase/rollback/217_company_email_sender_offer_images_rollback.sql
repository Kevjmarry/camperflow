-- Rollback 217: removes the company sender table and function, the offer-images bucket rules
-- and the image_url log column. Images already uploaded stay in storage (delete the bucket's files
-- in the dashboard first if the bucket itself should go). E-mails go back to CamperFlow's address.

BEGIN;

ALTER TABLE public.customer_offer_sends DROP COLUMN IF EXISTS image_url;

DROP POLICY IF EXISTS "Staff read own company offer images" ON storage.objects;
DROP POLICY IF EXISTS "Managers upload own company offer images" ON storage.objects;
DROP POLICY IF EXISTS "Managers delete own company offer images" ON storage.objects;
DELETE FROM storage.buckets b WHERE b.id = 'offer-images'
  AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'offer-images');

DROP FUNCTION IF EXISTS public.company_email_sender(uuid);
DROP TABLE IF EXISTS public.company_email_senders;
DROP FUNCTION IF EXISTS public.company_email_senders_guard();

COMMIT;
