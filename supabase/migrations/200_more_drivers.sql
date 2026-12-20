-- 200: Up to 5 drivers per booking (Epic audit 2026-12-20: second driver free, each further
-- driver €30, no maximum; 5 = the most seats in a camper). Was 2 (migrations 106, 113).
--
-- 1. booking_drivers.position: 1–5 (was 1–2).
-- 2. guest_save_checkin (online check-in): up to 5 drivers. Patched in its live definition
--    (one change, the rest and its privileges stay as they are).
-- Staff save drivers through RLS on booking_drivers, so (1) covers them. Contracts get
-- {{driver3..5.*}} and {{drivers.all}} (code only).
--
-- Rollback: supabase/rollback/200_rollback.sql

BEGIN;

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.booking_drivers'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) ~ 'position = ANY \(ARRAY\[1, 2\]\)'
  LOOP
    EXECUTE format('ALTER TABLE public.booking_drivers DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$$;
ALTER TABLE public.booking_drivers DROP CONSTRAINT IF EXISTS booking_drivers_position_check;
ALTER TABLE public.booking_drivers ADD CONSTRAINT booking_drivers_position_check CHECK (position BETWEEN 1 AND 5);

DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.guest_save_checkin(text, uuid, jsonb, jsonb)'::regprocedure);
  v_new := replace(v_def, 'jsonb_array_length(p_drivers) > 2', 'jsonb_array_length(p_drivers) > 5');
  IF v_new = v_def THEN
    RAISE EXCEPTION '200: the 2-driver limit was not found in guest_save_checkin';
  END IF;
  EXECUTE v_new;
END
$do$;

COMMIT;
