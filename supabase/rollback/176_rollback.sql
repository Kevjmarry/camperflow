-- Rollback for 176_widget_spec.sql: removes the widget rules, test link and test flag.
BEGIN;
DROP FUNCTION IF EXISTS public.mark_request_test(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.check_widget_test(uuid, uuid);
DROP FUNCTION IF EXISTS public.get_widget_rules(uuid);
ALTER TABLE public.booking_requests DROP COLUMN IF EXISTS is_test;
ALTER TABLE public.company_settings
  DROP COLUMN IF EXISTS widget_test_expires_at,
  DROP COLUMN IF EXISTS widget_test_token,
  DROP COLUMN IF EXISTS min_stay_rule,
  DROP COLUMN IF EXISTS widget_booking_months;
COMMIT;
