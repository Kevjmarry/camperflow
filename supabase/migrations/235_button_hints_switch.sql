-- 235: Button hints switch, approved by Kevin 2026-12-29.
--
-- Each staff member can turn the button hints (hover / press-and-hold explanations) off and on in
-- the Tips menu, remembered on every device. One column on the existing per-person row of 186
-- (staff_helper_state): its RLS already limits reads and writes to the person's own row in their
-- own company. On for everyone by default (existing rows included).
-- No functions, no new policies, no service-role key, nothing for anon.
-- Rollback: supabase/rollback/235_rollback.sql

BEGIN;

ALTER TABLE public.staff_helper_state
  ADD COLUMN IF NOT EXISTS hints_enabled boolean NOT NULL DEFAULT true;

COMMIT;
