-- Rollback 149: the function did not exist before; the app falls back to nothing,
-- so revert the app change (ChecklistDetailClient + dismiss-invoice-reminder) first.
DROP FUNCTION IF EXISTS public.patch_booking_staff_meta(uuid, text, jsonb);
