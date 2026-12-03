-- Rollback for migration 099: restores the live state before 099.
-- Before 099 none of these objects existed. The pg_cron extension itself is left installed
-- (harmless, and other jobs may use it later); only this migration's job is removed.

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'expire-booking-requests';

BEGIN;

DROP FUNCTION IF EXISTS public.confirm_booking_request(uuid, numeric, text);

ALTER TABLE public.booking_requests
  DROP COLUMN IF EXISTS staff_note,
  DROP COLUMN IF EXISTS final_price;

COMMIT;
