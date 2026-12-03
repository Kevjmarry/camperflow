-- Rollback for migration 097: restores the live state before 097.
-- Before 097 none of these objects existed, so the rollback removes them.
-- WARNING: deletes all booking requests.

BEGIN;

DROP FUNCTION IF EXISTS public.claim_booking_request_notification(uuid, uuid);
DROP FUNCTION IF EXISTS public.submit_booking_request(uuid, uuid, date, date, text, text, text, text, text, jsonb, uuid, numeric, text);
DROP TABLE IF EXISTS public.booking_requests;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS booking_requests_enabled;

COMMIT;
