-- Rollback for 143_customer_offers.sql. Everything 143 added is new (no existing definition
-- was replaced), so rolling back drops it. Unsubscribe records are lost.

BEGIN;

DROP FUNCTION IF EXISTS public.unsubscribe_customer_marketing(uuid);
DROP TABLE IF EXISTS public.customer_offer_sends;
DROP FUNCTION IF EXISTS public.customer_offer_sends_fill();
DROP INDEX IF EXISTS public.customers_unsubscribe_token_key;
ALTER TABLE public.customers
  DROP COLUMN IF EXISTS unsubscribe_token,
  DROP COLUMN IF EXISTS marketing_opt_out_at;

COMMIT;
