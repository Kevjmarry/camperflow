-- Rollback 150: the function did not exist before. Revert the booking edit page change first.
DROP FUNCTION IF EXISTS public.patch_booking_staff_meta_keys(uuid, jsonb);
