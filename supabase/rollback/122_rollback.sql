-- Rollback for migration 122 (guest portal PR 4: pickup and return slots).
-- 122 only adds objects (no existing function is replaced), so the rollback drops them.
-- Times guests already chose stay on the bookings (pickup_at / return_at); only the slot setup
-- and the "chosen by the guest" stamps are lost.

BEGIN;

DROP FUNCTION IF EXISTS public.guest_choose_slot(text, uuid, text, text);
DROP FUNCTION IF EXISTS public.get_guest_slots(text, uuid);
DROP FUNCTION IF EXISTS public.company_tz(uuid);
ALTER TABLE public.bookings
  DROP COLUMN IF EXISTS pickup_slot_chosen_at,
  DROP COLUMN IF EXISTS return_slot_chosen_at;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS slot_change_hours;
DROP TABLE IF EXISTS public.booking_slots;

COMMIT;
