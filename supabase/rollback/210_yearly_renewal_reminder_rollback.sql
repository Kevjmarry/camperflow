-- Rollback 210: removes the renewal-reminder columns (the app then sends no yearly reminder;
-- Stripe's own renewal e-mail setting is unaffected).
BEGIN;
ALTER TABLE public.companies
  DROP COLUMN IF EXISTS renewal_reminder_sent_for,
  DROP COLUMN IF EXISTS current_period_end,
  DROP COLUMN IF EXISTS billing_interval;
COMMIT;
