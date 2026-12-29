-- Rollback for 235_button_hints_switch.sql: removes the button hints switch column.
-- staff_helper_state otherwise stays as defined in 186 (policies and grants unchanged by 235).

BEGIN;

ALTER TABLE public.staff_helper_state DROP COLUMN IF EXISTS hints_enabled;

COMMIT;
