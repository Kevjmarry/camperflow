-- Rollback for 189 (instant booking). Drops the three functions and the new columns.
-- Requests and bookings made by instant booking stay (they are ordinary rows); only the
-- instant_* markers on the requests are removed.
BEGIN;
DROP FUNCTION IF EXISTS public.confirm_instant_request(uuid, uuid, numeric, numeric, text, text);
DROP FUNCTION IF EXISTS public.start_instant_request(uuid, uuid, numeric, numeric);
DROP FUNCTION IF EXISTS public.get_widget_instant(uuid);
ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS instant_issue,
  DROP COLUMN IF EXISTS instant_payment_ref,
  DROP COLUMN IF EXISTS instant_paid_at,
  DROP COLUMN IF EXISTS instant_amount,
  DROP COLUMN IF EXISTS instant_total,
  DROP COLUMN IF EXISTS instant;
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_instant_deposit_check;
ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS instant_min_days,
  DROP COLUMN IF EXISTS instant_deposit_value,
  DROP COLUMN IF EXISTS instant_deposit_type,
  DROP COLUMN IF EXISTS instant_booking_vehicle_ids,
  DROP COLUMN IF EXISTS instant_booking_enabled;
COMMIT;
