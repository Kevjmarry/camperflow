-- Migration 233: onboarding call checklist notes
--
-- company_settings.onboarding_call (jsonb, default {}): per checklist line, whether it was asked and
-- the customer is still to answer, and a short note: { "<line>": { "asked": true, "note": "…" } }.
-- Written by the company's managers (and CamperFlow support inside the company) through the
-- existing company_settings update policy; anon has no grant on it (091 grants listed columns only).
-- Rollback: supabase/rollback/233_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN onboarding_call jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(onboarding_call) = 'object' AND pg_column_size(onboarding_call) <= 20000);

COMMIT;
