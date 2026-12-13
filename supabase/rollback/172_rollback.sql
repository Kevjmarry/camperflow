-- Rollback for 172_discounts.sql
-- Removes the widget functions, the request columns and the discounts table (all discounts are lost).
-- Requests keep their discount_percent / discount_amount (migration 125 columns).

BEGIN;

DROP FUNCTION IF EXISTS public.apply_request_discount(uuid, uuid, uuid, numeric);
DROP FUNCTION IF EXISTS public.get_widget_discounts(uuid);
ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS discount_name,
  DROP COLUMN IF EXISTS discount_id;
DROP TABLE IF EXISTS public.discounts;

COMMIT;
