-- Rollback 154: remove the setup guide progress. Revert the app change first.
BEGIN;
ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS company_settings_setup_state_check;
ALTER TABLE public.company_settings DROP COLUMN IF EXISTS setup_state;
COMMIT;
