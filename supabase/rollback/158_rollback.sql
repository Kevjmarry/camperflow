-- Rollback for migration 158: remove request sources, the clean-up job and the switch.

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'purge-attribution-click-ids';

BEGIN;

DROP FUNCTION IF EXISTS public.purge_attribution_click_ids();
DROP FUNCTION IF EXISTS public.set_request_attribution(uuid, uuid, jsonb);
ALTER TABLE public.booking_requests DROP COLUMN IF EXISTS attribution;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS attribution_enabled;

COMMIT;
