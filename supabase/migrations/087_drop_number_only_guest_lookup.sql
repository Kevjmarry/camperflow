-- Migration 087: remove the number-only guest booking lookup (step 2 of 2)
--
-- Apply ONLY after the app that calls get_guest_booking(p_code, p_token) (migration
-- 086 + PR "guest access requires the link token") is live in production.
--   - DROP get_guest_booking_by_code(text): it returned customer contact data and
--     staff_metadata to anyone who knew (or guessed) a booking number.
--   - get_guest_checklists_by_code(text) is not used by the app; anon/authenticated
--     can no longer call it.
--
-- Rollback: supabase/rollback/087_rollback.sql (recreates the live definitions).

BEGIN;

DROP FUNCTION IF EXISTS public.get_guest_booking_by_code(text);

REVOKE EXECUTE ON FUNCTION public.get_guest_checklists_by_code(text) FROM PUBLIC, anon, authenticated;

COMMIT;
