-- Rollback 233: drops the onboarding call notes (the notes are lost).

BEGIN;

ALTER TABLE public.company_settings DROP COLUMN IF EXISTS onboarding_call;

COMMIT;
