-- Rollback for migration 086: removes the token-checked guest lookup.
-- The old get_guest_booking_by_code is untouched by 086, so nothing else to restore.
-- Only run this together with reverting the app to calling get_guest_booking_by_code.

BEGIN;

DROP FUNCTION IF EXISTS public.get_guest_booking(text, uuid);

COMMIT;
