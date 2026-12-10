-- Migration 154: setup guide progress per company
--
-- company_settings.setup_state (jsonb object), written by managers from the Setup guide page:
--   seen     true once the guide has been opened (a new company is sent there on its first visit
--            to Operations; existing companies are marked seen below, so nobody is redirected)
--   skipped  step keys the company chose "Skip, I'll come back to it" for
--   done     step keys marked done by hand (steps CamperFlow can't detect, e.g. checklists reviewed)
--
-- Staff read and write it through the existing company_settings policies (own company only).
-- anon has no access: 091 granted anon SELECT on 18 named columns only, and a new column is not
-- among them. The demo restore (146) only updates the columns in its snapshot, so it keeps this.
--
-- Rollback: supabase/rollback/154_rollback.sql

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS setup_state jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_setup_state_check
  CHECK (jsonb_typeof(setup_state) = 'object' AND char_length(setup_state::text) <= 2000);

-- Existing companies already know their way around: don't send them to the guide.
UPDATE public.company_settings SET setup_state = jsonb_build_object('seen', true);

COMMIT;
